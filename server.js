const express = require("express");
const fs = require("fs");
const Fuse = require("fuse.js");
const app = express();
const PORT = process.env.PORT || 3000;

// Load remedy data
const remedies = JSON.parse(fs.readFileSync("./remedies.json", "utf-8"));

// Set up Fuse.js for fuzzy searching
const fuse = new Fuse(remedies, {
  keys: ["title", "ingredients", "method"],
  threshold: 0.3
});

app.use(express.static("public"));
app.use(express.json());

app.post("/search", (req, res) => {
  const query = req.body.query;
  const results = fuse.search(query).slice(0, 5).map(r => r.item);
  res.json(results);
});

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
