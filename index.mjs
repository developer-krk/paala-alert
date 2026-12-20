// Paala Alert — one Lambda function, three jobs:
//   GET  /villages           -> list of supported villages (for the web page)
//   GET  /risk?village=hisar -> tonight's frost risk for one village
//   POST /register           -> save a farmer + subscribe their email to alerts
//   {"job":"nightly"}        -> sent by EventBridge Scheduler every evening

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { SNSClient, PublishCommand, SubscribeCommand } from "@aws-sdk/client-sns";

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});
const TABLE = process.env.TABLE_NAME; // e.g. paala-farmers
const TOPIC = process.env.TOPIC_ARN;  // ARN of the paala-alerts SNS topic

const VILLAGES = {
  bathinda:   { name: "Bathinda, Punjab",          lat: 30.21, lon: 74.95 },
  hisar:      { name: "Hisar, Haryana",            lat: 29.15, lon: 75.72 },
  ganganagar: { name: "Sri Ganganagar, Rajasthan", lat: 29.90, lon: 73.88 },
  agra:       { name: "Agra, Uttar Pradesh",       lat: 27.18, lon: 78.01 },
  srinagar:   { name: "Srinagar, Kashmir",         lat: 34.08, lon: 74.80 },
};

const json = (statusCode, data) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
});

// Step 1: get tonight's coldest hour from Open-Meteo (free, no API key)
async function tonight(v) {
  const url =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${v.lat}&longitude=${v.lon}` +
    "&hourly=temperature_2m,wind_speed_10m,cloud_cover" +
    "&timezone=Asia%2FKolkata&forecast_days=2";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo returned ${res.status}`);
  const h = (await res.json()).hourly;

  // Hourly data starts at 00:00 today (IST): index 18 = 6 PM today, 32 = 8 AM tomorrow
  let i = 18;
  for (let k = 19; k <= 32; k++) {
    if (h.temperature_2m[k] < h.temperature_2m[i]) i = k;
  }
  return {
    minTemp: h.temperature_2m[i],
    at: h.time[i].slice(11), // "05:00"
    wind: h.wind_speed_10m[i], // km/h
    cloud: h.cloud_cover[i],   // %
  };
}

// Step 2: turn the forecast into a risk level.
// The forecast is air temperature 2 m above the ground. On clear, calm nights
// the ground and leaves get several degrees colder than that, so a 3–4 °C
// forecast can still mean frost on the crop.
function riskLevel({ minTemp, wind, cloud }) {
  const clearAndCalm = cloud < 30 && wind < 10;
  if (minTemp <= 2 || (minTemp <= 4 && clearAndCalm)) return "HIGH";
  if (minTemp <= 5 || (minTemp <= 7 && clearAndCalm)) return "MEDIUM";
  return "LOW";
}

async function check(id) {
  const v = VILLAGES[id];
  if (!v) throw new Error(`Unknown village: ${id}`);
  const t = await tonight(v);
  return { village: id, name: v.name, ...t, risk: riskLevel(t) };
}

// Step 3: the alert farmers receive (Hindi first, English below)
function alertText(r) {
  return [
    `पाला चेतावनी — ${r.name}`,
    `आज रात तापमान ${r.minTemp}°C तक गिर सकता है (लगभग ${r.at} बजे)। फसल पर पाला पड़ने का खतरा है।`,
    `शाम को खेत में हल्की सिंचाई करें और नर्सरी व छोटे पौधों को ढक दें।`,
    ``,
    `Frost alert — ${r.name}: tonight's low is ${r.minTemp}°C around ${r.at}.`,
    `Lightly irrigate your field this evening and cover nurseries and young plants.`,
  ].join("\n");
}

// Nightly job: check every village that has at least one farmer, alert only on HIGH
async function nightly() {
  const { Items = [] } = await db.send(new ScanCommand({ TableName: TABLE }));
  const villages = [...new Set(Items.map((x) => x.village))];
  const results = [];
  for (const id of villages) {
    try {
      const r = await check(id);
      if (r.risk === "HIGH") {
        await sns.send(new PublishCommand({
          TopicArn: TOPIC,
          Subject: `Paala Alert: frost risk tonight in ${r.name}`,
          Message: alertText(r),
          MessageAttributes: { village: { DataType: "String", StringValue: id } },
        }));
      }
      results.push({ village: id, risk: r.risk, minTemp: r.minTemp, alerted: r.risk === "HIGH" });
    } catch (err) {
      results.push({ village: id, error: err.message });
    }
  }
  console.log(JSON.stringify(results));
  return results;
}

async function register({ name, email, village, crop }) {
  if (!email || !VILLAGES[village]) {
    return json(400, { error: "Please give an email and choose a village." });
  }
  await db.send(new PutCommand({
    TableName: TABLE,
    Item: { email, name, village, crop, registeredAt: new Date().toISOString() },
  }));
  try {
    // The filter policy means this person only gets alerts for their own village
    await sns.send(new SubscribeCommand({
      TopicArn: TOPIC,
      Protocol: "email",
      Endpoint: email,
      Attributes: { FilterPolicy: JSON.stringify({ village: [village] }) },
    }));
  } catch (err) {
    console.error(err);
    return json(200, { message: "Saved. This email is already subscribed (to change village, remove the old subscription in SNS)." });
  }
  return json(200, { message: "Registered! Check your email and click 'Confirm subscription'." });
}

export const handler = async (event) => {
  if (event.job === "nightly") return nightly();

  const method = event.requestContext?.http?.method;
  const path = event.rawPath;
  try {
    if (method === "GET" && path === "/villages") return json(200, VILLAGES);
    if (method === "GET" && path === "/risk") {
      return json(200, await check(event.queryStringParameters?.village));
    }
    if (method === "POST" && path === "/register") {
      const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body;
      return await register(JSON.parse(raw || "{}"));
    }
    return json(404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    return json(500, { error: err.message });
  }
};
