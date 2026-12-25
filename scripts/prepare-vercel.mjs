// Stage the frontend and Vercel function without local databases, configuration or credentials.
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "deploy-output", "twiggy-genie");
mkdirSync(join(output, "static"), { recursive: true });
mkdirSync(join(output, "api"), { recursive: true });
copyFileSync(
  join(root, "vercel", "gateway.mjs"),
  join(output, "api", "gateway.js"),
);
writeFileSync(
  join(output, "package.json"),
  JSON.stringify({ private: true, type: "module" }),
);
// Use the same compressed image as the Worker, and start fetching it during
// profile lookup rather than waiting for the first menu response.
copyFileSync(
  join(root, "edge", "food.jpg"),
  join(output, "static", "food.jpg"),
);
for (const file of readdirSync(join(root, "static"), { withFileTypes: true })) {
  if (file.name === "food.png") continue;
  if (!file.isFile() || !/\.(?:html|js|css|woff2|svg|png|txt)$/.test(file.name))
    continue;
  const dest = file.name === "index.html" ? output : join(output, "static");
  const src = join(root, "static", file.name);
  const target = join(dest, file.name);
  if (file.name === "main.js" || file.name === "index.html") {
    const text = readFileSync(src, "utf8").replaceAll(
      "/static/food.png",
      "/static/food.jpg",
    );
    writeFileSync(target, text);
  } else copyFileSync(src, target);
}
copyFileSync(join(root, "vercel", "vercel.json"), join(output, "vercel.json"));
console.log("Vercel project ready in deploy-output/twiggy-genie");
