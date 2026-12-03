const express = require("express");
const fs = require("fs");
const app = express();
const PORT = process.env.PORT || 3000;
const TRIALS_API = "https://clinicaltrials.gov/api/v2/studies";
const studyCache = new Map();

// Load remedy data
const remedies = JSON.parse(fs.readFileSync("./remedies.json", "utf-8"));

app.use(express.static("public"));
app.use(express.json());

function normalizeText(value) {
  return String(value || "").normalize("NFKC").replace(/ﬂ/g, "fl").replace(/ﬁ/g, "fi");
}

function herbsFrom(ingredients) {
  return normalizeText(ingredients)
    .split(",")
    .map((part) =>
      part
        .replace(/^(one|two|three|\d+)\s+(part|parts|tsp|tbsp|teaspoon|tablespoon)s?\s+(of\s+)?/i, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter((herb) => herb && !/water|jar|cheesecloth|strainer|alcohol|glycerin|wax paper/i.test(herb));
}

const HERB_TERMS = [
  ["ashwagandha", ["ashwagandha", "withania"]],
  ["licorice", ["licorice", "liquorice", "glycyrrhiza"]],
  ["holy basil", ["holy basil", "tulsi", "ocimum"]],
  ["passionflower", ["passionflower", "passiflora"]],
  ["lemon balm", ["lemon balm", "melissa"]],
  ["milk thistle", ["milk thistle", "silymarin", "silybum"]],
  ["dandelion", ["dandelion", "taraxacum"]],
  ["ginger", ["ginger", "zingiber"]],
  ["shatavari", ["shatavari"]],
  ["nettle", ["nettle", "urtica"]],
  ["raspberry", ["raspberry leaf", "rubus"]],
  ["honey", ["honey"]],
  ["vinegar", ["apple cider vinegar"]]
];

function termsForHerb(herb) {
  const text = normalizeText(herb).toLowerCase();
  const known = HERB_TERMS.find(([name]) => text.includes(name));
  if (known) return known[1];
  const word = keyHerbWord(herb);
  return word ? [word] : [];
}

function keyHerbWord(herb) {
  const skip = new Set(["root", "leaf", "leaves", "seed", "seeds", "bark", "peel", "dried", "extract", "flower", "flowers", "with", "mother", "part"]);
  const words = normalizeText(herb)
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 3 && !skip.has(word));
  return words[words.length - 1] || "";
}

function studyText(study) {
  return [study.title, study.summary, ...(study.conditions || [])].join(" ").toLowerCase();
}

function scoreStudy(study, herb, query) {
  const text = studyText(study);
  const terms = termsForHerb(herb);
  if (!terms.some((term) => text.includes(term))) return 0;

  let score = 5;
  for (const word of normalizeText(query).toLowerCase().split(/[^a-z]+/)) {
    if (word.length > 3 && text.includes(word)) score += 2;
  }
  if (study.status === "COMPLETED") score += 1;
  return score;
}

function trimSummary(summary) {
  const clean = String(summary || "").replace(/\s+/g, " ").trim();
  if (clean.length <= 280) return clean;
  return `${clean.slice(0, 277).replace(/\s+\S*$/, "")}...`;
}

async function fetchStudies(term) {
  const cached = studyCache.get(term);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.studies;

  const url = new URL(TRIALS_API);
  url.searchParams.set("query.term", term);
  url.searchParams.set("pageSize", "5");
  url.searchParams.set("fields", "NCTId,BriefTitle,OverallStatus,Condition,BriefSummary");

  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`ClinicalTrials.gov responded ${response.status}`);
  const data = await response.json();
  const studies = (data.studies || []).map((study) => {
    const protocol = study.protocolSection || {};
    const identification = protocol.identificationModule || {};
    return {
      nctId: identification.nctId,
      title: identification.briefTitle,
      status: protocol.statusModule?.overallStatus || "UNKNOWN",
      conditions: protocol.conditionsModule?.conditions || [],
      summary: trimSummary(protocol.descriptionModule?.briefSummary),
      url: identification.nctId ? `https://clinicaltrials.gov/study/${identification.nctId}` : ""
    };
  }).filter((study) => study.nctId && study.title);

  studyCache.set(term, { at: Date.now(), studies });
  return studies;
}

function pickStudies(studies, herb, query) {
  return studies
    .map((study) => ({ study, score: scoreStudy(study, herb, query) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((item) => item.study);
}

async function studiesFor(query, remedy) {
  const herbs = herbsFrom(remedy.ingredients).slice(0, 3);
  const attempts = herbs.length ? herbs : [""];

  for (const herb of attempts) {
    const term = [termsForHerb(herb)[0], query].filter(Boolean).join(" ").trim();
    if (!term) continue;
    try {
      const picked = pickStudies(await fetchStudies(term), herb, query);
      if (picked.length) return picked;
    } catch (error) {
      console.error("Clinical trial lookup failed:", error.message);
      return [];
    }
  }
  return [];
}

function titleMatches(title, query) {
  const normalizedTitle = normalizeText(title).toLowerCase();
  const words = normalizeText(query).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 0 && words.every((word) => normalizedTitle.includes(word));
}

app.post("/search", async (req, res) => {
  const query = String(req.body.query || "").trim();
  if (!query) return res.json([]);

  const phrase = normalizeText(query).toLowerCase();
  const matches = remedies
    .filter((item) => titleMatches(item.title, query))
    .sort((a, b) => {
      const aTitle = normalizeText(a.title).toLowerCase();
      const bTitle = normalizeText(b.title).toLowerCase();
      return aTitle.indexOf(phrase) - bTitle.indexOf(phrase);
    })
    .slice(0, 5);
  const results = await Promise.all(matches.map(async (item) => {
    const { raw_text, ...remedy } = item;
    return { ...remedy, studies: await studiesFor(query, remedy) };
  }));
  res.json(results);
});

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
