# Steam Library Matcher

Web app per confrontare le librerie Steam di un gruppo di amici e trovare rapidamente titoli multiplayer condivisi.

## Avvio

1. Crea una Steam Web API key e registra `http://localhost:3000/auth/steam/return` come return URL.
2. Copia `.env.example` in `.env` e inserisci `STEAM_API_KEY` e un `SESSION_SECRET` casuale.
3. Avvia tutto con:

```bash
docker compose up --build
```

Apri `http://localhost:5173`. L'API è esposta su `http://localhost:3000`.

## Componenti

- React 19, Vite, Mantine, React Query e TanStack Table per interfaccia, cache client e tabella ordinabile.
- Express/Node 22 con Steam OpenID; le sessioni persistono su Redis.
- PostgreSQL conserva utenti, gruppi e membri dei gruppi.
- Redis conserva per 24 ore liste amici, profili, librerie, dettagli Store e recensioni Steam.

## API

Le API autenticabili disponibili sono `GET /api/me`, `POST /api/logout`, `GET /api/friends`, CRUD su `/api/groups` e `GET /api/group/:id/library`. Le route richiedono la sessione Steam, salvo `/api/me` e `/health`.

## Note operative

Una libreria privata viene segnalata e non è selezionabile nella creazione del gruppo. Per pubblicare dietro HTTPS, imposta `COOKIE_SECURE=true` e usa URL HTTPS coerenti per frontend e backend.
