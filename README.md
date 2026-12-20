# ❄️ Paala Alert — frost warnings for farmers

**Demo video:** https://youtu.be/89FZSzAwpZQ

## The problem

It's a December evening in a village near Hisar. A mustard farmer goes to sleep. By 5 AM the temperature drops close to zero, frost (*paala*) settles on the leaves and flowers, and a big part of the crop is damaged before he wakes up.

There is a cheap fix: a light irrigation of the field in the evening keeps the ground warmer through the night, and nurseries can be covered. But he only does it **if he knows frost is coming that night**. Weather apps show air temperature (for example, "4°C") and say nothing about whether that means frost on his crop.

## What Paala Alert does

1. A farmer picks their village and registers once.
2. Every evening at 5 PM, Paala Alert checks tonight's forecast for every registered village.
3. If frost risk is **HIGH**, the farmers of that village get an alert in Hindi and English: how cold it will get, around what time, and what to do this evening.
4. Anyone can open the page and check tonight's risk for their village.

## How it works

```mermaid
flowchart LR
    EB["EventBridge Scheduler<br/>(5 PM IST daily)"] -->|"job: nightly"| L["AWS Lambda"]
    L --> OM["Open-Meteo API<br/>(tonight 6 PM → 8 AM)"]
    L --> DB[("DynamoDB<br/>registered farmers + villages")]
    L --> SNS["Amazon SNS"]
    SNS -->|"filtered by village"| F["Farmers' email"]
    W["Web page"] --> FU["Lambda Function URL<br/>/villages, /risk, /register"]
    FU --> L
```

**AWS services used**
- **AWS Lambda** — the frost-risk logic, the nightly job and the web API (Function URL)
- **Amazon EventBridge Scheduler** — runs the check every evening at 5 PM IST
- **Amazon DynamoDB** — stores registered farmers and their villages
- **Amazon SNS** — sends alerts; each subscription has a filter policy, so a farmer only hears about their own village

## The hard part: from air temperature to frost

Forecasts give air temperature 2 m above the ground. On clear, calm nights the ground and leaves get several degrees colder than that, so a forecast of 3–4°C can still mean frost on the crop. Paala Alert looks at tonight's coldest hour and the cloud cover and wind at that hour:

| Risk | Rule |
|---|---|
| HIGH | low ≤ 2°C, or low ≤ 4°C on a clear (< 30% cloud) and calm (< 10 km/h wind) night |
| MEDIUM | low ≤ 5°C, or low ≤ 7°C on a clear and calm night |
| LOW | everything else |

Alerts go out **only for HIGH**. If farmers get warnings every night, they stop listening, so MEDIUM is shown on the page but doesn't trigger an alert.

These thresholds are a first version and should be tuned with local agricultural advisories and real frost observations.

## Run it yourself

1. DynamoDB table `paala-farmers`, partition key `email` (String).
2. SNS standard topic `paala-alerts`.
3. Lambda `paala-alert` (Node.js 22.x or later) with `index.mjs`; env vars `TABLE_NAME` and `TOPIC_ARN`; timeout 30 s; role allowed to use DynamoDB and SNS.
4. Lambda Function URL (auth NONE, CORS allow origin `*`, methods GET and POST, header `content-type`).
5. EventBridge Scheduler: cron `0 17 * * ? *`, time zone Asia/Kolkata, target the Lambda with payload `{"job":"nightly"}`.
6. Put the Function URL into `index.html` and open it.

## What's next

- **SMS and WhatsApp alerts.** Email is used in this prototype; SMS to Indian numbers needs TRAI DLT registration, which is the next step for real farmers.
- Any village by location instead of a fixed list.
- Crop-specific thresholds (potato, mustard and chickpea react differently).
- Voice alerts for farmers who don't read.

## AI tools used

Claude was used to help write the Lambda code, the web page and this writeup.
