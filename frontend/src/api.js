const API = import.meta.env.VITE_API_URL || "http://localhost:3000";
async function request(path, options = {}) {
  const response = await fetch(`${API}${path}`, { credentials: "include", headers: { "Content-Type": "application/json", ...(options.headers || {}) }, ...options });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || body.error || "Request failed");
  return body;
}
export const api = { login: () => { window.location.assign(`${API}/auth/steam`); }, me: () => request("/api/me"), logout: () => request("/api/logout", { method: "POST" }), friends: () => request("/api/friends"), groups: () => request("/api/groups"), createGroup: (group) => request("/api/groups", { method: "POST", body: JSON.stringify(group) }), updateGroup: (id, group) => request(`/api/groups/${id}`, { method: "PUT", body: JSON.stringify(group) }), deleteGroup: (id) => request(`/api/groups/${id}`, { method: "DELETE" }), library: (id) => request(`/api/group/${id}/library`) };
