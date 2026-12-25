import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = join(__dirname, "config.json");
const outDir = join(__dirname, "data");
const outPath = join(outDir, "github.json");

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!token) {
  console.log("No GITHUB_TOKEN found — skipping fetch. Renderer will use sample data.");
  process.exit(0);
}

const config = JSON.parse(await readFile(configPath, "utf8"));
const login = config.username;

const query = `
query($login: String!) {
  user(login: $login) {
    login
    name
    followers {
      totalCount
    }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      totalCount
      nodes {
        name
        stargazerCount
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges {
            size
            node {
              name
              color
            }
          }
        }
      }
    }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            date
            contributionCount
            contributionLevel
          }
        }
      }
    }
    pullRequests {
      totalCount
    }
    issues {
      totalCount
    }
  }
}
`;

const res = await fetch("https://api.github.com/graphql", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "User-Agent": `${login}-profile-cards`,
  },
  body: JSON.stringify({ query, variables: { login } }),
});

if (!res.ok) {
  const body = await res.text();
  throw new Error(`GitHub GraphQL API failed (${res.status}): ${body}`);
}

const json = await res.json();
if (json.errors?.length) {
  throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
}

const user = json.data?.user;
if (!user) {
  throw new Error(`User "${login}" not found in GitHub GraphQL response.`);
}

const repoNodes = user.repositories?.nodes || [];
const stars = repoNodes.reduce((sum, r) => sum + (r.stargazerCount || 0), 0);

const langMap = new Map();
for (const repo of repoNodes) {
  for (const edge of repo.languages?.edges || []) {
    const name = edge.node?.name;
    if (!name) continue;
    const prev = langMap.get(name) || { name, size: 0, color: edge.node?.color || "#26A641" };
    prev.size += edge.size || 0;
    langMap.set(name, prev);
  }
}

const languages = [...langMap.values()]
  .sort((a, b) => b.size - a.size)
  .slice(0, 8);

const weeks = user.contributionsCollection?.contributionCalendar?.weeks || [];
const days = weeks.flatMap((w) =>
  (w.contributionDays || []).map((d) => ({
    date: d.date,
    count: d.contributionCount,
    level: levelToNum(d.contributionLevel),
  }))
);

const payload = {
  fetchedAt: new Date().toISOString(),
  username: user.login,
  stats: {
    commits: user.contributionsCollection?.totalCommitContributions ?? 0,
    prs: Math.max(
      user.contributionsCollection?.totalPullRequestContributions ?? 0,
      user.pullRequests?.totalCount ?? 0
    ),
    issues: Math.max(
      user.contributionsCollection?.totalIssueContributions ?? 0,
      user.issues?.totalCount ?? 0
    ),
    stars,
    repos: user.repositories?.totalCount ?? repoNodes.length,
    followers: user.followers?.totalCount ?? 0,
  },
  languages,
  calendar: {
    totalContributions: user.contributionsCollection?.contributionCalendar?.totalContributions ?? 0,
    weeks: weeks.map((w) =>
      (w.contributionDays || []).map((d) => ({
        date: d.date,
        count: d.contributionCount,
        level: levelToNum(d.contributionLevel),
      }))
    ),
    ...computeStreaks(days),
  },
};

await mkdir(outDir, { recursive: true });
await writeFile(outPath, JSON.stringify(payload, null, 2), "utf8");
console.log(`Saved GitHub data for @${login} to profile/data/github.json`);

function levelToNum(level) {
  switch (level) {
    case "FIRST_QUARTILE":
      return 1;
    case "SECOND_QUARTILE":
      return 2;
    case "THIRD_QUARTILE":
      return 3;
    case "FOURTH_QUARTILE":
      return 4;
    default:
      return 0;
  }
}

function computeStreaks(days) {
  let longest = { count: 0, start: "", end: "" };
  let runCount = 0;
  let runStart = "";

  for (const d of days) {
    if (d.count > 0) {
      if (runCount === 0) runStart = d.date;
      runCount += 1;
      if (runCount >= longest.count) {
        longest = { count: runCount, start: runStart, end: d.date };
      }
    } else {
      runCount = 0;
      runStart = "";
    }
  }

  let currentCount = 0;
  let currentEnd = "";
  let currentStart = "";
  for (let i = days.length - 1; i >= 0; i -= 1) {
    const d = days[i];
    if (i === days.length - 1 && d.count === 0) {
      continue; // allow today to be empty without breaking streak
    }
    if (d.count > 0) {
      if (currentCount === 0) currentEnd = d.date;
      currentStart = d.date;
      currentCount += 1;
    } else {
      break;
    }
  }

  const rangeStart = days[0]?.date || "";
  const rangeEnd = days[days.length - 1]?.date || "";

  return {
    rangeStart,
    rangeEnd,
    currentStreak: { count: currentCount, start: currentStart, end: currentEnd },
    longestStreak: longest,
  };
}
