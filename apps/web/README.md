# Synapse web

Run `npm run dev` from either the repository root or this directory to start
Next.js, the Rust API, and the Python AI engine together. Open the URL printed
by Next.js, usually [http://127.0.0.1:3000](http://127.0.0.1:3000).
Press Ctrl+C to stop the stack.

The browser checks both backends through `GET /api/health`. The launcher
passes the Rust API URL to Next.js and the Python service URL to Rust.

If you already have backends running and need only the frontend, run
`npm run dev:web` from this directory. Set `SYNAPSE_API_URL` in the Next.js
server environment to override its default of `http://127.0.0.1:8080`.
