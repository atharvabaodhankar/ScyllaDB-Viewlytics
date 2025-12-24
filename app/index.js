const express = require("express");
const cassandra = require("cassandra-driver");

const app = express();
app.use(express.json());

function getCurrentMinute() {
  const now = new Date();
  now.setSeconds(0, 0);
  return now.toISOString();
}


// connect to ScyllaDB (service name = scylla)
const client = new cassandra.Client({
  contactPoints: ["scylla"],
  localDataCenter: "datacenter1"
});

// retry logic (important)
async function initDB(retries = 10) {
  try {
    // 1. Create keyspace first
    await client.execute(`
      CREATE KEYSPACE IF NOT EXISTS demo
      WITH replication = {
        'class': 'SimpleStrategy',
        'replication_factor': 1
      }
    `);

    // 2. Switch to keyspace
    await client.execute(`USE demo`);

    // 3. Create table
    await client.execute(`
      CREATE TABLE IF NOT EXISTS page_views_by_day (
        page_id TEXT,
        date TEXT,
        views COUNTER,
        PRIMARY KEY (page_id, date)
      )
    `);

    console.log("Connected to ScyllaDB and initialized schema");
  } catch (err) {
    console.log("ScyllaDB not ready, retrying...", retries);
    if (retries === 0) throw err;
    await new Promise(res => setTimeout(res, 5000));
    return initDB(retries - 1);
  }
}


initDB();

function getTodayDate() {
  return new Date().toISOString().split("T")[0];
}

const RATE_LIMIT = 5;

app.get("/protected", async (req, res) => {
  try {
    const { userId } = req.query;

    if (!userId) {
      return res.status(400).json({ error: "userId is required" });
    }

    const minute = getCurrentMinute();

    // increment counter
    await client.execute(
      "UPDATE rate_limit_by_user SET count = count + 1 WHERE user_id = ? AND minute = ?",
      [userId, minute],
      { prepare: true }
    );

    // read counter
    const result = await client.execute(
      "SELECT count FROM rate_limit_by_user WHERE user_id = ? AND minute = ?",
      [userId, minute],
      { prepare: true }
    );

    const count = Number(result.rows[0]?.count || 0);

    if (count > RATE_LIMIT) {
      return res.status(429).json({
        error: "Rate limit exceeded"
      });
    }

    res.json({
      message: "Request allowed",
      count
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Rate limiter error" });
  }
});


// track page view
app.post("/track/:pageId", async (req, res) => {
  try {
    const { pageId } = req.params;
    const date = getTodayDate();

    await client.execute(
      "UPDATE page_views_by_day SET views = views + 1 WHERE page_id = ? AND date = ?",
      [pageId, date],
      { prepare: true }
    );

    res.json({ message: "View tracked" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to track view" });
  }
});

// get analytics
app.get("/analytics/:pageId", async (req, res) => {
  try {
    const { pageId } = req.params;
    const { date } = req.query;

    if (!date) {
      return res.status(400).json({ error: "date is required" });
    }

    const result = await client.execute(
      "SELECT views FROM page_views_by_day WHERE page_id = ? AND date = ?",
      [pageId, date],
      { prepare: true }
    );

    const views = result.rows[0]?.views || 0;

    res.json({ pageId, date, views });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch analytics" });
  }
});

app.listen(3000, () => {
  console.log("API running on http://localhost:3000");
});
