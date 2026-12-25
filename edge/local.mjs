// Test the Worker on Node 24 using the same SQL statements as D1.
import http from "node:http";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import worker from "./dist/server/index.js";
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(fs.readFileSync("drizzle/0000_twiggy.sql", "utf8"));
const DB = {
  prepare(query) {
    const stmt = sqlite.prepare(query);
    return {
      bind(...args) {
        return {
          first: () => stmt.get(...args),
          run: () => ({ meta: stmt.run(...args) }),
        };
      },
    };
  },
  batch(ops) {
    sqlite.exec("BEGIN");
    try {
      const result = ops.map((x) => x.run());
      sqlite.exec("COMMIT");
      return result;
    } catch (e) {
      sqlite.exec("ROLLBACK");
      throw e;
    }
  },
};
http
  .createServer(async (req, res) => {
    const request = new Request("http://127.0.0.1:8091" + req.url, {
      method: req.method,
      headers: req.headers,
      body: ["HEAD", "GET"].includes(req.method) ? undefined : req,
      duplex: "half",
    });
    const result = await worker.fetch(request, { DB });
    res.writeHead(result.status, Object.fromEntries(result.headers));
    if (result.body) Readable.fromWeb(result.body).pipe(res);
    else res.end();
  })
  .listen(8091, "127.0.0.1", () => console.log("http://127.0.0.1:8091"));
