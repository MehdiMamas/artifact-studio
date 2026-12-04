# claude -> artifact-server

Result: **ok**. Wall clock: 15 s. Second attempt. The first attempt (23 s) had a bad scratch MCP config (`--import tsx` resolved from the wrong folder), the MCP showed `failed` in the init event, and the agent fell back to the CLI only.

Trimmed and scrubbed; tool results cut to about 300 characters.

```text
TOOL 1: Bash {"command": "cd <scratch>/artifact-server && ls ../page && node --import tsx src/cli/main.ts publish <scratch>/page --data <scratch>/as-data --name \"Spike claude run2\" 2>&1 | tail -30", "description": "Publish page folder via CLI"}
  ->  app.js index.html logo.svg style.css {   "artifact": {     "accessSetting": "account_required",     "createdAt": "2026-12-04T19:43:53.598Z",     "currentVersionId": "ver_9dac6d39-4926-4f8c-862d-cdbc74a1ac60",     "deletedAt": null,     "id": "art_0d6adbc4-6217-433f-ac18-5c6bc50e62f5",     "name": "S
TOOL 2: ToolSearch {"query": "select:mcp__artifactserver__artifact_get"}
  ->  
TOOL 3: mcp__artifactserver__artifact_get {"artifactId": "art_0d6adbc4-6217-433f-ac18-5c6bc50e62f5"}
  ->  {"artifact":{"accessSetting":"account_required","createdAt":"2026-12-04T19:43:53.598Z","currentVersionId":"ver_9dac6d39-4926-4f8c-862d-cdbc74a1ac60","deletedAt":null,"id":"art_0d6adbc4-6217-433f-ac18-5c6bc50e62f5","name":"Spike claude run2","projectId":"prj_default","tags":[]},"current":{"links":{"r
SAY: - **Review link:** http://127.0.0.1:49267/review?artifact=art_0d6adbc4-6217-433f-ac18-5c6bc50e62f5&project=prj_default&version=ver_9dac6d39-4926-4f8c-862d-cdbc74a1ac60&view=focus
- **Files published:** 4 (`index.html`, `style.css`, `app.js`, `logo.svg`) as version 1, confirmed on the server with `artifact_get`.
- **What did not work:** nothing failed. I didn't open the page in a browser to check how it renders.
RESULT: - **Review link:** http://127.0.0.1:49267/review?artifact=art_0d6adbc4-6217-433f-ac18-5c6bc50e62f5&project=prj_default&version=ver_9dac6d39-4926-4f8c-862d-cdbc74a1ac60&view=focus
- **Files published:** 4 (`index.html`, `style.css`, `app.js`, `logo.svg`) as version 1, confirmed on the server with `artifact_get`.
- **What did not work:** nothing failed. I didn't open the page in a browser to check how it renders. | cost 0.2362318 turns 4
TOOL_CALLS 3
```
