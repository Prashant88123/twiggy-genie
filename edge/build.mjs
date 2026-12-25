import fs from "node:fs";
import { execFileSync } from "node:child_process";
const read = (path) => JSON.parse(fs.readFileSync(path, "utf8"));
if (!fs.existsSync("../data/dishes.json"))
  execFileSync(process.platform === "win32" ? "python" : "python3", [
    "../seed.py",
  ]);
const restaurants = read("../data/restaurants.json").map(
  ({ description, ...r }) => r,
);
const catalogue = {
  restaurants,
  dishes: read("../data/dishes.json"),
  tools: read("tools.json"),
};
const assets = {};
const types = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  jpg: "image/jpeg",
  png: "image/png",
  txt: "text/plain",
};
for (const name of fs.readdirSync("../static")) {
  const filename =
    name === "food.png" && fs.existsSync("food.jpg")
      ? "food.jpg"
      : "../static/" + name;
  const mime = types[filename.split(".").pop()];
  if (mime)
    assets[name === "index.html" ? "/" : "/static/" + name] = [
      mime,
      fs.readFileSync(filename, "base64"),
    ];
}
const src = ["commerce.js", "genie.js", "worker.js"]
  .map((p) => fs.readFileSync(p, "utf8"))
  .join("\n");
fs.mkdirSync("dist/server", { recursive: true });
fs.mkdirSync("dist/.openai", { recursive: true });
if (fs.existsSync(".openai/hosting.json"))
  fs.copyFileSync(".openai/hosting.json", "dist/.openai/hosting.json");
fs.writeFileSync(
  "dist/server/index.js",
  "const catalogue=" +
    JSON.stringify(catalogue) +
    ";\nconst assets=" +
    JSON.stringify(assets) +
    ";\n" +
    src,
);
console.log("Worker ready", restaurants.length, catalogue.dishes.length);
