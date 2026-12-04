# Free Automation Bridge: Parent Homework Emails + Coach Texted Lines ($0)

This single Google Apps Script runs in your existing Google account for **$0** and handles **both**:
1. **Automatic Parent Homework Email Alerts:** Whenever Coach assigns a new clip to a player (`#3`–`#98`), any parent/player who entered their email on that player's Homework card automatically receives a clean email with a **`▶️ Watch Homework on Web Portal`** button (`?homework=1`).
2. **SMS-to-Email Pre-Game Lineup Importer:** Coach texts `yourgmail+lines@gmail.com` with lines (`L1: 7 9 11 ...`) and they sync straight into Firestore.

## 2-Minute Setup (`script.google.com`)
1. Open **https://script.google.com** → **New Project**.
2. Paste the contents of [`scripts/apps_script_lines_bridge.gs`](apps_script_lines_bridge.gs).
3. Click **Triggers (clock icon on left)** → **Add Trigger**:
   - Choose function to run: **`runAllFiveMinuteTasks`**
   - Event source: **Time-driven** → **Minutes timer** → **Every 5 minutes**
   - Save and approve Gmail + external URL permissions once.

## Built-In Web Fallback (Works Immediately Without Setup)
Even before enabling the 5-minute trigger above:
- Parents see an **In-App `🔔 New Homework` Banner** at the top of the portal whenever unwatched clips are waiting.
- Inside **Assign Clips → Homework Watched & Player Questions**, Coach can click **`📧 Email Parents`** at any time to open a pre-filled BCC email to all subscribed parents of tonight's assigned players with the web link.
