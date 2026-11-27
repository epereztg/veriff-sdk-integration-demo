# Notes for Claude Code

Read README.md first: it holds the purpose, architecture, storyline and next steps.

- Zero dependencies on purpose (Node built-ins only), so the demo runs anywhere
  without `npm install`. Ask before adding a package.
- Never commit `.env`. Use Veriff **test** integrations only.
- Veriff API details in the code were written from the public docs; check
  devdocs.veriff.com before relying on any header, field or status code.
- To add a product: add/adjust its entry in `products.js`, implement its flow in
  `server.js`, keep logging every request/response/webhook through `log()` so it
  shows in the developer console, then set `wired: true`.
