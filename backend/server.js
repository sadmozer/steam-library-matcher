import crypto from "node:crypto";
import fs from "node:fs";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import session from "express-session";
import passport from "passport";
import { Strategy as SteamStrategy } from "passport-steam";
import { Pool } from "pg";
import { createClient } from "redis";
import { RedisStore } from "connect-redis";
import axios from "axios";

dotenv.config();

console.log("DATABASE_URL:", !!process.env.DATABASE_URL);
console.log("POSTGRES_URL:", !!process.env.POSTGRES_URL);
console.log("REDIS_URL:", !!process.env.REDIS_URL);
console.log(
  Object.keys(process.env)
    .filter(k =>
      k.startsWith("POSTGRES") ||
      k.includes("DATABASE") ||
      k.includes("REDIS"))
);

const required = ["DATABASE_URL", "REDIS_URL", "SESSION_SECRET", "STEAM_API_KEY", "BACKEND_URL", "FRONTEND_URL"];
for (const key of required) if (!process.env[key]) throw new Error(`Missing required environment variable: ${key}`);

const app = express();
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const redis = createClient({ url: process.env.REDIS_URL });
const TTL = 60 * 60 * 24;
const steamApi = axios.create({ timeout: 15_000 });

await redis.connect();
await pool.query(fs.readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));

app.set("trust proxy", process.env.NODE_ENV === "production" ? 1 : 0);
app.use(express.json({ limit: "100kb" }));
app.use(cors({ credentials: true, origin: process.env.FRONTEND_URL }));
app.use(session({
  store: new RedisStore({ client: redis, prefix: "session:" }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { secure: process.env.COOKIE_SECURE === "true", httpOnly: true, sameSite: "lax", maxAge: 30 * 24 * 60 * 60 * 1000 }
}));
app.use(passport.initialize());
app.use(passport.session());

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));
passport.use(new SteamStrategy({
  returnURL: `${process.env.BACKEND_URL}/auth/steam/return`, realm: process.env.BACKEND_URL, apiKey: process.env.STEAM_API_KEY
}, async (_identifier, profile, done) => {
  try {
    const user = { steamId: profile.id, name: profile.displayName, avatar: profile.photos?.at(-1)?.value ?? null };
    await pool.query(`INSERT INTO users (steam_id, persona_name, avatar) VALUES ($1, $2, $3)
      ON CONFLICT (steam_id) DO UPDATE SET persona_name = EXCLUDED.persona_name, avatar = EXCLUDED.avatar`, [user.steamId, user.name, user.avatar]);
    done(null, user);
  } catch (error) { done(error); }
}));

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const requireAuth = (req, res, next) => req.user ? next() : res.status(401).json({ error: "unauthorized" });
const cacheKey = (namespace, value) => `steam:${namespace}:${crypto.createHash("sha256").update(value).digest("hex")}`;
async function cached(namespace, value, loader) {
  const key = cacheKey(namespace, value);
  const hit = await redis.get(key);
  if (hit) return JSON.parse(hit);
  const result = await loader();
  await redis.setEx(key, TTL, JSON.stringify(result));
  return result;
}
async function steamWeb(path, params, namespace) {
  const query = new URLSearchParams({ key: process.env.STEAM_API_KEY, ...params }).toString();
  return cached(namespace, `${path}?${query}`, async () => (await steamApi.get(`https://api.steampowered.com${path}?${query}`)).data);
}
async function getOwnedGames(steamId) {
  try {
    const data = await steamWeb("/IPlayerService/GetOwnedGames/v1/", { steamid: steamId, include_appinfo: "true", include_played_free_games: "true" }, "owned-games");
    return { public: typeof data.response?.game_count === "number", games: data.response?.games ?? [] };
  } catch (error) {
    if (error.response?.status === 403) return { public: false, games: [] };
    throw error;
  }
}
function validateGroup(body) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const members = Array.isArray(body?.members) ? [...new Set(body.members.filter((id) => /^\d{17}$/.test(id)))] : [];
  if (!name || name.length > 80 || !members.length) return null;
  return { name, members };
}
async function assertMembersAreFriends(ownerId, members) {
  const data = await steamWeb("/ISteamUser/GetFriendList/v1/", { steamid: ownerId, relationship: "friend" }, "friend-list");
  const friends = new Set((data.friendslist?.friends ?? []).map((friend) => friend.steamid));
  return members.every((id) => friends.has(id));
}

app.get("/auth/steam", passport.authenticate("steam"));
app.get("/auth/steam/return", passport.authenticate("steam", { failureRedirect: `${process.env.FRONTEND_URL}/?login=failed` }), (_req, res) => res.redirect(process.env.FRONTEND_URL));
app.get("/", (_req, res) => res.json({ name: "Steam Library Matcher API", health: "/health", frontend: process.env.FRONTEND_URL }));
app.post("/api/logout", requireAuth, (req, res, next) => req.logout((error) => {
  if (error) return next(error);
  req.session.destroy((destroyError) => destroyError ? next(destroyError) : res.status(204).end());
}));
app.get("/api/me", (req, res) => res.json(req.user ? { authenticated: true, user: req.user } : { authenticated: false }));

app.get("/api/friends", requireAuth, asyncRoute(async (req, res) => {
  const list = await steamWeb("/ISteamUser/GetFriendList/v1/", { steamid: req.user.steamId, relationship: "friend" }, "friend-list");
  const ids = (list.friendslist?.friends ?? []).map((friend) => friend.steamid);
  if (!ids.length) return res.json([]);
  const summaries = await steamWeb("/ISteamUser/GetPlayerSummaries/v2/", { steamids: ids.join(",") }, "player-summaries");
  const players = summaries.response?.players ?? [];
  const access = await mapLimit(players, 6, async (player) => ({ steamId: player.steamid, ...(await getOwnedGames(player.steamid)) }));
  const publicById = new Map(access.map((item) => [item.steamId, item.public]));
  res.json(players.map((player) => ({ steamId: player.steamid, name: player.personaname, avatar: player.avatarfull || player.avatar, online: player.personastate > 0, libraryPublic: publicById.get(player.steamid) ?? false })));
}));

app.get("/api/groups", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(`SELECT g.id, g.name, g.created_at, COALESCE(array_agg(gm.friend_steam_id) FILTER (WHERE gm.friend_steam_id IS NOT NULL), '{}') AS members
    FROM groups g LEFT JOIN group_members gm ON gm.group_id = g.id WHERE g.owner_steam_id = $1 GROUP BY g.id ORDER BY g.created_at DESC`, [req.user.steamId]);
  res.json(result.rows);
}));
async function saveGroup(req, res, update = false) {
  const group = validateGroup(req.body);
  if (!group) return res.status(400).json({ error: "invalid_group", message: "Name and at least one valid Steam friend are required." });
  if (!await assertMembersAreFriends(req.user.steamId, group.members)) return res.status(400).json({ error: "invalid_members" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let groupId;
    if (update) {
      const result = await client.query("UPDATE groups SET name = $1 WHERE id = $2 AND owner_steam_id = $3 RETURNING id", [group.name, req.params.id, req.user.steamId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "group_not_found" }); }
      groupId = result.rows[0].id;
      await client.query("DELETE FROM group_members WHERE group_id = $1", [groupId]);
    } else groupId = (await client.query("INSERT INTO groups (owner_steam_id, name) VALUES ($1, $2) RETURNING id", [req.user.steamId, group.name])).rows[0].id;
    await client.query("INSERT INTO group_members (group_id, friend_steam_id) SELECT $1, unnest($2::varchar[])", [groupId, group.members]);
    await client.query("COMMIT");
    res.status(update ? 200 : 201).json({ id: groupId, ...group });
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
app.post("/api/groups", requireAuth, asyncRoute((req, res) => saveGroup(req, res)));
app.put("/api/groups/:id", requireAuth, asyncRoute((req, res) => saveGroup(req, res, true)));
app.delete("/api/groups/:id", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query("DELETE FROM groups WHERE id = $1 AND owner_steam_id = $2", [req.params.id, req.user.steamId]);
  res.status(result.rowCount ? 204 : 404).end();
}));

async function appDetails(appid) {
  return cached("app-details", String(appid), async () => {
    const response = await steamApi.get("https://store.steampowered.com/api/appdetails", { params: { appids: appid, cc: "us", l: "english" } });
    return response.data[appid]?.data ?? null;
  });
}
async function appReviews(appid) {
  return cached("reviews", String(appid), async () => (await steamApi.get(`https://store.steampowered.com/appreviews/${appid}`, { params: { json: 1, language: "all", purchase_type: "all", num_per_page: 0 } })).data.query_summary ?? null);
}
function normalizeGame(game, details, reviews, owners) {
  const categories = details?.categories?.map((item) => item.description) ?? [];
  const genres = details?.genres?.map((item) => item.description) ?? [];
  const isSinglePlayerOnly = categories.includes("Single-player") && !categories.some((item) => ["Multi-player", "Online Co-op", "LAN Co-op", "Shared/Split Screen", "Shared/Split Screen Co-op", "PvP"].includes(item));
  return { appid: game.appid, name: details?.name ?? game.name, headerImage: details?.header_image ?? null, price: details?.is_free ? 0 : (details?.price_overview?.final ?? null) / 100, currency: details?.price_overview?.currency ?? "USD", reviews, metacritic: details?.metacritic?.score ?? null, categories, maxPlayers: details?.max_players ?? null, support: categories, genres, developers: details?.developers ?? [], publishers: details?.publishers ?? [], releaseDate: details?.release_date?.date ?? null, owners, ownerCount: owners.length, singlePlayerOnly: isSinglePlayerOnly, controller: categories.includes("Full controller support") || categories.includes("Partial Controller Support"), vr: categories.some((item) => item.includes("VR")), earlyAccess: details?.is_early_access ?? false, type: details?.type ?? "game", description: details?.short_description ?? "", screenshots: details?.screenshots?.map((shot) => shot.path_full) ?? [], steamUrl: `https://store.steampowered.com/app/${game.appid}` };
}
async function mapLimit(values, limit, callback) {
  const results = new Array(values.length);
  let index = 0;
  async function worker() { while (index < values.length) { const current = index++; results[current] = await callback(values[current]); } }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}
app.get("/api/group/:id/library", requireAuth, asyncRoute(async (req, res) => {
  const startedAt = Date.now();
  console.info(`[library] Loading group ${req.params.id} for ${req.user.steamId}`);
  const group = await pool.query("SELECT id FROM groups WHERE id = $1 AND owner_steam_id = $2", [req.params.id, req.user.steamId]);
  if (!group.rowCount) return res.status(404).json({ error: "group_not_found" });
  const friends = (await pool.query("SELECT friend_steam_id FROM group_members WHERE group_id = $1", [req.params.id])).rows.map((row) => row.friend_steam_id);
  const members = [req.user.steamId, ...friends];
  const libraries = await Promise.all(members.map(async (steamId) => ({ steamId, ...(await getOwnedGames(steamId)) })));
  const merged = new Map();
  for (const library of libraries.filter((item) => item.public)) for (const game of library.games) {
    const item = merged.get(game.appid) ?? { game, owners: [] }; item.owners.push(library.steamId); merged.set(game.appid, item);
  }
  const games = await mapLimit([...merged.values()], 6, async ({ game, owners }) => {
    const [details, reviews] = await Promise.all([appDetails(game.appid), appReviews(game.appid)]);
    return normalizeGame(game, details, reviews, owners);
  });
  games.sort((a, b) => b.ownerCount - a.ownerCount || a.name.localeCompare(b.name));
  console.info(`[library] Group ${req.params.id} ready: ${games.length} games in ${Date.now() - startedAt}ms`);
  res.json({ members, unavailableMembers: libraries.filter((item) => !item.public).map((item) => item.steamId), games });
}));

app.get("/health", asyncRoute(async (_req, res) => { await pool.query("SELECT 1"); res.json({ ok: true }); }));
app.use((error, _req, res, _next) => { console.error(error); res.status(error.status || 500).json({ error: "internal_error", message: process.env.NODE_ENV === "development" ? error.message : "Unexpected server error" }); });
const server = app.listen(process.env.PORT || 3000, () => console.info(`API listening on ${process.env.PORT || 3000}`));
async function shutdown() { server.close(); await redis.quit(); await pool.end(); }
process.on("SIGTERM", shutdown); process.on("SIGINT", shutdown);
