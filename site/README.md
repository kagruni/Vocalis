# Vocalis public site

This is the standalone public landing page for Vocalis. It is intentionally dependency-free so
Railway can deploy it as a small Node service.

Run locally from this directory with:

```bash
npm start
```

The server listens on `PORT` and exposes `/health` for Railway health checks.
