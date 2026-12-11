# Contributing to TalentGPT v2

Thanks for helping improve TalentGPT. This project values small, well-tested changes over large speculative ones.

## Code of conduct

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Be direct about code, kind about people.

## Development setup

```bash
git clone <your-fork-url> talentgpt-v2
cd talentgpt-v2
npm run setup
cp .env.example .env
```

For a fast loop without Python:

```bash
npm run demo:js
```

For the full stack (API + FAISS service):

```bash
npm run demo
```

The app is at http://localhost:3000. Demo mode needs no Anthropic key.

## Before you start

- Search existing issues and pull requests.
- For a new feature, open an issue describing the user problem before writing a large patch.
- For security issues, **do not open a public issue**. Follow [SECURITY.md](SECURITY.md).
- Keep pull requests focused. A bug fix should not carry an unrelated refactor.

## Project conventions

### Backend

- ESM only (`import`/`export`), Node 20+ APIs.
- Files are small and named for their responsibility (`camelCase.js`).
- Validate every external input with Zod. Model tool arguments are untrusted input.
- Throw `AppError(status, message, options)` for expected HTTP failures; let the central handler format the response.
- Scope every database query by user ID. There are no admin bypasses.
- Never log tokens, passwords, API keys or full resume text.
- Tools return structured, JSON-serialisable objects. Prose belongs to Claude or the demo renderer.
- Add `.js` extensions to relative imports.

### Frontend

- Vanilla ES modules; no framework, bundler or build step.
- Escape model output before formatting. Do not introduce raw `innerHTML` with untrusted text.
- Keep state in the single `state` object and render from it.
- Test keyboard access and the mobile drawers when changing layout.

### Python RAG service

- Type hints on public functions.
- Keep the service stateless apart from `RAG_DATA_DIR`.
- Any new endpoint needs a Pydantic request/response model and a test.
- Run `python -m ruff check rag-service`.

### Documentation

Update these when behaviour changes:

- `docs/API.md` for routes, payloads or SSE events.
- `docs/ARCHITECTURE.md` for component boundaries, data flow or invariants.
- `README.md` for setup, configuration or user-facing capabilities.
- `.env.example` for every new environment variable.

## Adding a tool

1. Create `backend/src/tools/myTool.js` exporting `{ name, description, input_schema, schema, execute }`.
2. Validate all inputs with Zod. Return a compact structured object.
3. Scope DB access with `ctx.userId`.
4. Register it in `backend/src/tools/registry.js`.
5. Add tests in `backend/tests/tools.test.js`: success, validation failure, and the empty-state case.
6. If demo mode should use it, add a planning branch and renderer in `backend/src/agent/demoMode.js`.
7. Only update the system prompt if the model needs new guidance about *when* to use the tool.

The tool count is intentionally nine. Adding a tenth changes the product contract, so discuss it in an issue first.

## Testing

Run the same checks CI runs:

```bash
npm run lint
npm test
```

Useful subsets:

```bash
npm run test:backend
npm run test:rag
npm run smoke          # boots a demo server and exercises the main flows
node --check frontend/js/app.js
```

Guidelines:

- New backend behaviour needs a test. Tests use the Node built-in runner and isolated temp directories.
- Do not mock the tool registry in tool tests; call the real implementation with an isolated DB.
- Agent tests use a fake LLM client that returns scripted `tool_use` responses.
- Python tests use FastAPI `TestClient` and a temp `RAG_DATA_DIR`.
- If you fix a bug, add a regression test that fails before the fix.

## Commits and pull requests

Use clear, imperative commit subjects, ideally Conventional Commits:

```
feat: add salary negotiation anchor script
fix: pair tool results by tool_use_id
docs: document SSE heartbeat
test: cover expired session rejection
```

A pull request should include:

- The user-visible problem and the chosen solution.
- Exact test commands and results.
- Screenshots for UI changes.
- Notes on migrations, configuration or deployment changes.
- Confirmation that no secrets or personal data are included.

## Review expectations

Reviewers look for:

- Correctness under failure: timeouts, tool errors, empty resumes, missing indexes.
- Security: auth scoping, input validation, output escaping.
- Test quality: would the test fail if the behaviour regressed?
- Consistency with existing structure and naming.
- Documentation that matches the code.

Address review comments with follow-up commits. Squash on merge if your host prefers it.

## License

By contributing you agree that your contribution is licensed under the MIT License.
