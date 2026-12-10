/**
 * Aurora Tigers U13A — 100% Free Automation Bridge (Google Apps Script)
 * -----------------------------------------------------------------------------
 * 1) SMS-to-Email Lineup Importer (coach texts lines -> Cloud Firestore)
 * 2) Automatic Parent Homework Email Notifier (new homework -> HTML email + web link!)
 *
 * Setup: https://script.google.com -> New Project -> Paste this file.
 * Add a Time-driven trigger for `runAllFiveMinuteTasks` every 5 minutes.
 */

const CONFIG = {
  GMAIL_SEARCH_QUERY: 'is:unread (to:+lines OR from:9055055216 OR subject:"Tigers Lines" OR subject:"Game Lines")',
  FIREBASE_PROJECT_ID: 'aurora-tigers-u13a',
  PORTAL_WEB_URL: 'https://scottrepository.github.io/U13A-Tigers-2026-2027/',
  GAMES_LIBRARY_RAW_URL: 'https://raw.githubusercontent.com/ScottRepository/U13A-Tigers-2026-2027/main/games_library.json',
  TEAMSNAP_SCHEDULE_RAW_URL: 'https://raw.githubusercontent.com/ScottRepository/U13A-Tigers-2026-2027/main/teamsnap_schedule.json',
  COACH_SMS_EMAIL: '9055055216@msg.telus.com',
  COACH_MMS_EMAIL: '9055055216@mms.telusmobility.com',
  REPLY_TO_ALIAS: 'scottcarpentier+lines@gmail.com',
  // Paste your Gemini API key here OR in Apps Script -> Project Settings -> Script Properties -> GEMINI_API_KEY
  GEMINI_API_KEY: ''
};

const ROSTER = {
  '3': 'Stewart Dolmage', '5': 'Nathan Zhao', '7': 'Maxwell Dey',
  '9': 'Oliver Patterson', '10': 'Arjun Manjunath', '11': 'Andrew Bichay',
  '13': 'Matthew Hart', '16': 'Joshua Liu', '18': 'Nathan Carinci',
  '21': 'Caleb Irgengioro-Wu', '23': 'Easton Carpentier', '27': 'Alen Fazlic',
  '28': 'Ross Elley', '76': 'Matt Davis', '88': 'Roy Chen',
  '97': 'Hudson Millar', '98': 'Hudson Barfitt'
};

/**
 * Single 5-minute trigger entry point: syncs texted lines AND emails parents on new homework!
 */
function runAllFiveMinuteTasks() {
  syncTextedLinesToFirestore();
  sendNewHomeworkEmailAlerts();
  sendPreGameCoachReminderIfDue();
}

function getLastConfirmedLineupFromFirestore() {
  try {
    const url = 'https://firestore.googleapis.com/v1/projects/' + CONFIG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/lineups';
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) return null;
    const docs = (JSON.parse(resp.getContentText()).documents || []);
    let best = null;
    let bestTime = '';
    docs.forEach(doc => {
      const f = doc.fields || {};
      const lu = fromFirestoreValue(f.lineup);
      if (!lu) return;
      const upd = (doc.updateTime || '');
      if (upd > bestTime) {
        bestTime = upd;
        best = {
          game_title: fromFirestoreValue(f.game_title) || 'Last Game',
          lineup: lu
        };
      }
    });
    return best;
  } catch (e) {
    return null;
  }
}

function formatLineupBrief(lu) {
  if (!lu) return '';
  const unit = (u, keys) => u ? keys.map(k => u[k]).filter(Boolean).map(n => String(n).toUpperCase() === 'AP' ? 'AP' : '#' + n).join(' ') : '';
  return [
    'L1: ' + unit(lu.f1, ['lw', 'c', 'rw']),
    'L2: ' + unit(lu.f2, ['lw', 'c', 'rw']),
    'L3: ' + unit(lu.f3, ['lw', 'c', 'rw']),
    'D1: ' + unit(lu.d1, ['ld', 'rd']),
    'D2: ' + unit(lu.d2, ['ld', 'rd']),
    'D3: ' + unit(lu.d3, ['ld', 'rd']),
    'G: #' + (lu.goalie || '13')
  ].join('\n');
}

function sendPreGameCoachReminderIfDue() {
  if (!CONFIG.COACH_SMS_EMAIL) return;
  const now = new Date();
  const hourEst = Number(Utilities.formatDate(now, 'America/Toronto', 'H'));
  // Only send at or after 9:00 AM Eastern so we never text Coach at midnight!
  if (hourEst < 9) return;

  const next = getNextScheduledGameInfo();
  if (!next || !next.dateIso) return;
  const todayIso = Utilities.formatDate(now, 'America/Toronto', 'yyyy-MM-dd');
  if (next.dateIso !== todayIso) return;

  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('COACH_REMINDER_SENT_' + todayIso)) return;

  const last = getLastConfirmedLineupFromFirestore();
  const linesText = last ? formatLineupBrief(last.lineup) : 'No prior lines saved.';

  // Telus @msg.telus.com blocks URLs and prefers <=160 char plain-text SMS segments:
  const msg1 = 'Tigers Game Today vs ' + next.opponent + ' (' + next.time + '). Last lines:\n' + linesText;
  const msg2 = 'Same lines tonight? Reply "no changes", "Caleb out AP in", or L1/L2/L3/D1/D2/D3/G numbers.';

  MailApp.sendEmail({
    to: CONFIG.COACH_SMS_EMAIL,
    replyTo: CONFIG.REPLY_TO_ALIAS || undefined,
    subject: 'Tigers Lines',
    body: msg1.substring(0, 155)
  });
  Utilities.sleep(1500);
  MailApp.sendEmail({
    to: CONFIG.COACH_SMS_EMAIL,
    replyTo: CONFIG.REPLY_TO_ALIAS || undefined,
    subject: 'Tigers Lines',
    body: msg2
  });
  props.setProperty('COACH_REMINDER_SENT_' + todayIso, '1');
}

/**
 * Optional 1-click test in Google Apps Script editor: Run -> sendTestCoachSmsNow
 */
function sendTestCoachSmsNow() {
  if (!CONFIG.COACH_SMS_EMAIL) return;
  MailApp.sendEmail({
    to: CONFIG.COACH_SMS_EMAIL,
    replyTo: CONFIG.REPLY_TO_ALIAS || undefined,
    subject: 'Tigers Lines',
    body: 'Hi Coach! Tigers Lineup Bot connected. Reply "no changes" or text lines anytime before games.'
  });
}

/**
 * Automatically emails subscribed parents whenever Coach assigns a new homework clip to their player (#).
 */
function sendNewHomeworkEmailAlerts() {
  const baseUrl = 'https://firestore.googleapis.com/v1/projects/' + CONFIG.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
  let trayClips = [];
  try {
    const trayResp = UrlFetchApp.fetch(baseUrl + '/tray/shared_coaching_tray', { muteHttpExceptions: true });
    if (trayResp.getResponseCode() !== 200) return;
    const trayDoc = JSON.parse(trayResp.getContentText());
    trayClips = fromFirestoreValue(trayDoc.fields && trayDoc.fields.clips) || [];
  } catch (e) {
    return;
  }
  if (!trayClips.length) return;

  // Fetch subscribed parent emails per jersey #
  const subsByJersey = {};
  try {
    const subResp = UrlFetchApp.fetch(baseUrl + '/homework_subscribers', { muteHttpExceptions: true });
    if (subResp.getResponseCode() === 200) {
      const subData = JSON.parse(subResp.getContentText());
      (subData.documents || []).forEach(doc => {
        const jersey = doc.name.split('/').pop();
        const emails = fromFirestoreValue(doc.fields && doc.fields.emails) || [];
        if (emails.length) subsByJersey[String(jersey)] = emails;
      });
    }
  } catch (e) {}

  // Track already-notified clipId_jersey pairs in ScriptProperties so parents never get duplicate emails
  const props = PropertiesService.getScriptProperties();
  let sentMap = {};
  try {
    sentMap = JSON.parse(props.getProperty('SENT_HW_ALERTS_V1') || '{}');
  } catch (e) {
    sentMap = {};
  }

  // Group newly assigned clips by jersey #
  const pendingByJersey = {};
  trayClips.forEach(clip => {
    const players = Array.isArray(clip.assigned_players) && clip.assigned_players.length
      ? clip.assigned_players.map(String)
      : (clip.assigned_player && clip.assigned_player !== 'none' ? [String(clip.assigned_player)] : []);
    players.forEach(num => {
      const key = clip.id + '_' + num;
      if (sentMap[key]) return;
      if (!subsByJersey[num] || !subsByJersey[num].length) return;
      if (!pendingByJersey[num]) pendingByJersey[num] = [];
      pendingByJersey[num].push({ clip: clip, key: key });
    });
  });

  let updated = false;
  Object.keys(pendingByJersey).forEach(num => {
    const items = pendingByJersey[num];
    const emails = subsByJersey[num] || [];
    const pName = ROSTER[num] || ('Player #' + num);
    const webLink = CONFIG.PORTAL_WEB_URL + '?homework=1';

    const clipLinesHtml = items.map(it => {
      const c = it.clip;
      const note = c.coach_notes ? ('<br><em style="color:#475569;">Coach Note: "' + c.coach_notes + '"</em>') : '';
      const audioTag = c.audio_note_id ? ' 🔊 <strong>(Includes Coach Voice Note)</strong>' : '';
      return '<li style="margin-bottom:8px;"><strong>' + (c.title || 'Game Clip') + '</strong> (' + (c.game_title || 'Match Film') + ')' + audioTag + note + '</li>';
    }).join('');

    const htmlBody =
      '<div style="font-family:Arial,sans-serif;max-width:560px;padding:20px;border:1px solid #e2e8f0;border-radius:12px;">' +
      '<h2 style="margin-top:0;color:#0f172a;">🐯 New Tigers Video Homework for #' + num + ' ' + pName + '</h2>' +
      '<p style="color:#334155;font-size:14px;">Coach just posted ' + items.length + ' new video review clip' + (items.length > 1 ? 's' : '') + ' for <strong>#' + num + ' ' + pName + '</strong>:</p>' +
      '<ul style="color:#1e293b;font-size:14px;padding-left:20px;">' + clipLinesHtml + '</ul>' +
      '<p style="margin:22px 0;">' +
      '<a href="' + webLink + '" style="background:#FDBB30;color:#0f172a;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block;">▶️ Watch Homework on Web Portal</a>' +
      '</p>' +
      '<p style="color:#64748b;font-size:12px;">Tip: Select #' + num + ' at the top of the Homework tab, tap <strong>Play Coach Voice → Video</strong>, and click <strong>I Watched This</strong> (or ask Coach a follow-up question right under the clip!).</p>' +
      '</div>';

    emails.forEach(email => {
      GmailApp.sendEmail(email, '🐯 New Tigers Video Homework for #' + num + ' ' + pName, 'Watch new video homework here: ' + webLink, {
        htmlBody: htmlBody,
        name: 'Aurora Tigers U13A Video Hub'
      });
    });

    items.forEach(it => { sentMap[it.key] = true; });
    updated = true;
  });

  if (updated) {
    props.setProperty('SENT_HW_ALERTS_V1', JSON.stringify(sentMap));
  }
}

function syncTextedLinesToFirestore() {
  const threads = GmailApp.search(CONFIG.GMAIL_SEARCH_QUERY, 0, 10);
  if (!threads.length) return;

  const targetGame = getTargetGameInfo();
  if (!targetGame || !targetGame.id) return;

  threads.forEach(thread => {
    const messages = thread.getMessages();
    const latestMsg = messages[messages.length - 1];
    const body = latestMsg.getPlainBody() || '';
    let parsed = parseLinesText(body);
    let sourceType = 'sms_text';

    // Check for screenshot / whiteboard photo attachment (MMS-to-Email or Email)
    if (!parsed.matchedAny) {
      const attachments = latestMsg.getAttachments({ includeInlineImages: true, includeAttachments: true }) || [];
      for (let i = 0; i < attachments.length; i++) {
        const att = attachments[i];
        const ct = String(att.getContentType() || '').toLowerCase();
        if (ct.indexOf('image/') === 0) {
          const imgParsed = parseLineupImageWithGemini(att);
          if (imgParsed && imgParsed.matchedAny) {
            parsed = imgParsed;
            sourceType = 'mms_screenshot_vision';
            break;
          }
        }
      }
    }

    if (parsed.matchedAny) {
      writeLineupToFirestore(targetGame.id, targetGame.title, parsed.lineup, parsed.dressed, targetGame.dateIso, sourceType);
      thread.markRead();
      if (CONFIG.COACH_SMS_EMAIL) {
        const brief = formatLineupBrief(parsed.lineup).replace(/\n/g, ' | ');
        const confirmTxt = ('Lines saved (' + (sourceType === 'mms_screenshot_vision' ? 'photo' : 'text') + ') for ' + (targetGame.shortLabel || targetGame.title) + ': ' + brief).substring(0, 155);
        MailApp.sendEmail({
          to: CONFIG.COACH_SMS_EMAIL,
          replyTo: CONFIG.REPLY_TO_ALIAS || undefined,
          subject: 'Tigers Lines',
          body: confirmTxt
        });
      }
    }
  });
}

/**
 * Uses Gemini Flash Vision to read a screenshot or whiteboard photo of the lines!
 */
function parseLineupImageWithGemini(attachmentBlob) {
  const apiKey = CONFIG.GEMINI_API_KEY || PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '';
  if (!apiKey) {
    Logger.log('Screenshot attachment detected, but GEMINI_API_KEY is not set in CONFIG or Script Properties.');
    return null;
  }
  try {
    const mimeType = attachmentBlob.getContentType() || 'image/jpeg';
    const b64 = Utilities.base64Encode(attachmentBlob.getBytes());
    const rosterLines = Object.keys(ROSTER).map(num => '#' + num + ' ' + ROSTER[num]).join(', ');
    const prompt =
      'Extract the hockey game lineup from this coach screenshot or whiteboard photo for the Aurora Tigers U13A.\n' +
      'Official Roster: ' + rosterLines + '.\n' +
      'Map any player first name, last name, nickname, or jersey number to their exact jersey number string from the Official Roster. ' +
      'If an affiliate / call-up player is listed (or "AP"), use "AP". Leave empty slots as "".\n' +
      'Return ONLY valid JSON with this exact schema:\n' +
      '{"f1":{"lw":"","c":"","rw":""},"f2":{"lw":"","c":"","rw":""},"f3":{"lw":"","c":"","rw":""},"d1":{"ld":"","rd":""},"d2":{"ld":"","rd":""},"d3":{"ld":"","rd":""},"goalie":"13"}';

    const payload = {
      contents: [{
        parts: [
          { text: prompt },
          { inline_data: { mime_type: mimeType, data: b64 } }
        ]
      }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    };

    const modelsToTry = ['gemini-3.5-flash', 'gemini-3.5-flash-lite'];
    let resp = null;
    for (let m = 0; m < modelsToTry.length; m++) {
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + modelsToTry[m] + ':generateContent?key=' + encodeURIComponent(apiKey);
      resp = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
      if (resp.getResponseCode() === 200) break;
    }
    if (!resp || resp.getResponseCode() !== 200) {
      Logger.log('Gemini Vision error: ' + (resp ? resp.getContentText() : 'no response'));
      return null;
    }
    const data = JSON.parse(resp.getContentText());
    const rawJson = (((data.candidates || [])[0] || {}).content || {}).parts[0].text || '{}';
    const lu = JSON.parse(rawJson);
    const lineup = {
      f1: lu.f1 || { lw: '', c: '', rw: '' },
      f2: lu.f2 || { lw: '', c: '', rw: '' },
      f3: lu.f3 || { lw: '', c: '', rw: '' },
      d1: lu.d1 || { ld: '', rd: '' },
      d2: lu.d2 || { ld: '', rd: '' },
      d3: lu.d3 || { ld: '', rd: '' },
      goalie: String(lu.goalie || '13').replace(/[^0-9]/g, '') || '13'
    };
    const dressedSet = new Set();
    let count = 0;
    ['f1', 'f2', 'f3', 'd1', 'd2', 'd3'].forEach(u => {
      Object.values(lineup[u] || {}).forEach(v => {
        const clean = String(v || '').trim();
        if (ROSTER[clean]) { dressedSet.add(Number(clean)); count++; }
        else if (clean.toUpperCase() === 'AP') { count++; }
      });
    });
    if (ROSTER[lineup.goalie]) dressedSet.add(Number(lineup.goalie));
    return { matchedAny: count >= 3, lineup: lineup, dressed: Array.from(dressedSet) };
  } catch (e) {
    Logger.log('parseLineupImageWithGemini exception: ' + e);
    return null;
  }
}

function sendPreGameLineupReminder() {
  if (!CONFIG.COACH_SMS_EMAIL) return;
  const nextGame = getNextScheduledGameInfo();
  if (!nextGame) return;

  const subject = 'Tigers Lines: ' + nextGame.opponent;
  const body =
    'Game today vs ' + nextGame.opponent + ' (' + nextGame.time + ').\n' +
    'Reply with lines to auto-load video AI:\n' +
    'L1: # # #\nL2: # # #\nL3: # # #\nD1: # #\nD2: # #\nG: #';

  const opts = CONFIG.REPLY_TO_ALIAS ? { replyTo: CONFIG.REPLY_TO_ALIAS } : {};
  GmailApp.sendEmail(CONFIG.COACH_SMS_EMAIL, subject, body, opts);
}

function parseLinesText(rawText) {
  const lineup = {
    f1: { lw: '', c: '', rw: '' },
    f2: { lw: '', c: '', rw: '' },
    f3: { lw: '', c: '', rw: '' },
    d1: { ld: '', rd: '' },
    d2: { ld: '', rd: '' },
    d3: { ld: '', rd: '' },
    goalie: '13'
  };
  const dressed = new Set();
  let matchedAny = false;

  const resolveTokens = (txt) => {
    const out = [];
    const tokens = txt.replace(/[#,:;/\-]+/g, ' ').trim().split(/\s+/);
    tokens.forEach(tok => {
      if (!tok) return;
      if (ROSTER[tok]) { out.push(tok); return; }
      const lower = tok.toLowerCase();
      for (const [num, name] of Object.entries(ROSTER)) {
        if (lower.length >= 3 && name.toLowerCase().split(/\s+/).some(p => p.startsWith(lower))) {
          out.push(num);
          break;
        }
      }
    });
    return out;
  };

  rawText.split(/[\r\n|]+/).forEach(line => {
    const clean = line.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    const stripped = clean.replace(/^(line\s*\d|l\d|pair\s*\d|d\d|goalie|g)\b/i, '');
    const ids = resolveTokens(stripped);
    ids.forEach(id => dressed.add(Number(id)));

    if (/^(l1|line\s*1)\b/.test(lower) && ids.length) {
      lineup.f1 = { lw: ids[0] || '', c: ids[1] || '', rw: ids[2] || '' }; matchedAny = true;
    } else if (/^(l2|line\s*2)\b/.test(lower) && ids.length) {
      lineup.f2 = { lw: ids[0] || '', c: ids[1] || '', rw: ids[2] || '' }; matchedAny = true;
    } else if (/^(l3|line\s*3)\b/.test(lower) && ids.length) {
      lineup.f3 = { lw: ids[0] || '', c: ids[1] || '', rw: ids[2] || '' }; matchedAny = true;
    } else if (/^(d1|pair\s*1)\b/.test(lower) && ids.length) {
      lineup.d1 = { ld: ids[0] || '', rd: ids[1] || '' }; matchedAny = true;
    } else if (/^(d2|pair\s*2)\b/.test(lower) && ids.length) {
      lineup.d2 = { ld: ids[0] || '', rd: ids[1] || '' }; matchedAny = true;
    } else if (/^(d3|pair\s*3)\b/.test(lower) && ids.length) {
      lineup.d3 = { ld: ids[0] || '', rd: ids[1] || '' }; matchedAny = true;
    } else if (/^(g|goalie)\b/.test(lower) && ids.length) {
      lineup.goalie = ids[0]; matchedAny = true;
    }
  });

  // Natural-language fallback: "no changes" / "same" / "Caleb not here tonight so we have an AP"
  if (!matchedAny) {
    const lowerAll = String(rawText || '').toLowerCase();
    const lastSaved = getLastConfirmedLineupFromFirestore();
    if (lastSaved && lastSaved.lineup) {
      const base = JSON.parse(JSON.stringify(lastSaved.lineup));
      const allSkaterIds = Object.keys(ROSTER).map(Number);
      const outIds = [];
      const hasAbsentPhrase = /\b(no changes|same|unchanged|not here|out|absent|sick|injured|missing|away|scratch|ap)\b/.test(lowerAll);
      if (hasAbsentPhrase) {
        Object.entries(ROSTER).forEach(([num, fullName]) => {
          const parts = fullName.toLowerCase().split(/\s+/);
          const numHit = new RegExp('(?:#|\\b)' + num + '\\b').test(lowerAll);
          const nameHit = parts.some(p => p.length >= 3 && new RegExp('\\b' + p + '\\b').test(lowerAll));
          if ((numHit || nameHit) && /\b(not here|out|absent|sick|injured|missing|away|scratch)\b/.test(lowerAll)) {
            outIds.push(String(num));
          }
        });
        if (outIds.length > 0 || /\b(no changes|same|unchanged)\b/.test(lowerAll)) {
          ['f1', 'f2', 'f3', 'd1', 'd2', 'd3'].forEach(unitKey => {
            if (!base[unitKey]) return;
            Object.keys(base[unitKey]).forEach(slot => {
              if (outIds.includes(String(base[unitKey][slot]))) {
                base[unitKey][slot] = /\bap\b/.test(lowerAll) ? 'AP' : '';
              }
            });
          });
          const dressedFiltered = allSkaterIds.filter(id => !outIds.includes(String(id)));
          return { matchedAny: true, lineup: base, dressed: dressedFiltered };
        }
      }
    }
  }

  return { matchedAny, lineup, dressed: Array.from(dressed) };
}

function getTargetGameInfo() {
  // 1. If there is a pending/unanalyzed video already in games_library.json, attach to it
  try {
    const resp = UrlFetchApp.fetch(CONFIG.GAMES_LIBRARY_RAW_URL);
    const data = JSON.parse(resp.getContentText());
    const games = data.games || [];
    const pending = games.find(g => String(g.ai_engine || '').includes('Pending'));
    if (pending) {
      return { id: pending.id, title: pending.title, dateIso: pending.date || '', shortLabel: pending.opponent || pending.title };
    }
    // 2. Otherwise attach to the next upcoming scheduled game (with date_iso so auto_sync.py matches the video automatically once uploaded!)
    const nextSched = getNextScheduledGameInfo();
    if (nextSched && nextSched.dateIso) {
      return {
        id: 'sched_' + nextSched.dateIso,
        title: nextSched.dateIso + ' Tigers vs. ' + nextSched.opponent,
        dateIso: nextSched.dateIso,
        shortLabel: 'vs ' + nextSched.opponent
      };
    }
    const target = games[0];
    return target ? { id: target.id, title: target.title, dateIso: target.date || '', shortLabel: target.opponent || target.title } : null;
  } catch (e) {
    return null;
  }
}

function getNextScheduledGameInfo() {
  try {
    const resp = UrlFetchApp.fetch(CONFIG.TEAMSNAP_SCHEDULE_RAW_URL);
    const data = JSON.parse(resp.getContentText());
    const todayIso = Utilities.formatDate(new Date(), 'America/Toronto', 'yyyy-MM-dd');
    const events = (data.events || []).filter(e => e.eventType !== 'practice' && e.dateIso && e.dateIso >= todayIso);
    events.sort((a, b) => String(a.dateIso).localeCompare(String(b.dateIso)));
    const upcoming = events[0];
    if (!upcoming) return null;
    return {
      opponent: upcoming.opponent || upcoming.title || 'Opponent',
      time: upcoming.time || upcoming.date || 'Game Time',
      dateIso: upcoming.dateIso || ''
    };
  } catch (e) {
    return null;
  }
}

function fromFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) return ((val.arrayValue && val.arrayValue.values) || []).map(fromFirestoreValue);
  if ('mapValue' in val) {
    const out = {};
    const fields = (val.mapValue && val.mapValue.fields) || {};
    Object.keys(fields).forEach(k => { out[k] = fromFirestoreValue(fields[k]); });
    return out;
  }
  return null;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === 'object') {
    const fields = {};
    Object.keys(val).forEach(k => { fields[k] = toFirestoreValue(val[k]); });
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function writeLineupToFirestore(gameId, gameTitle, lineup, dressed, dateIso, sourceType) {
  const allIds = Object.keys(ROSTER).map(Number);
  const scratches = dressed.length >= 5 ? allIds.filter(id => !dressed.includes(id)) : [];
  const docUrl =
    'https://firestore.googleapis.com/v1/projects/' +
    CONFIG.FIREBASE_PROJECT_ID +
    '/databases/(default)/documents/lineups/' +
    encodeURIComponent(gameId);

  const fieldsObj = {
    game_id: { stringValue: gameId },
    game_title: { stringValue: gameTitle || 'Game' },
    lineup: toFirestoreValue(lineup),
    attendance: toFirestoreValue({
      game_id: gameId,
      dressed: dressed,
      scratches: scratches,
      verified: true,
      source: sourceType || 'sms_email_bridge',
      calibrated_at: new Date().toISOString()
    })
  };
  if (dateIso) {
    fieldsObj.date_iso = { stringValue: String(dateIso) };
  }

  const payload = { fields: fieldsObj };

  UrlFetchApp.fetch(docUrl, {
    method: 'patch',
    contentType: 'application/json',
    payload: JSON.stringify(payload)
  });
}
