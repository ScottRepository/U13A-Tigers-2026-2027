/**
 * Aurora Tigers U13A - Automation Bridge (Google Apps Script)
 * 1) Email / SMS / Screenshot Lineup Importer + Pre-Game & Post-Game Checks
 * 2) Parent Homework Email Notifier
 * Trigger: Run runAllFiveMinuteTasks every 5 minutes.
 */

const CONFIG = {
  GMAIL_SEARCH_QUERY: 'newer_than:5d (from:johnbarfitt@rogers.com OR from:9055055216 OR deliveredto:scottcarpentier+lines@gmail.com OR to:scottcarpentier+lines@gmail.com OR subject:lines OR subject:lineup)',
  FIREBASE_PROJECT_ID: 'aurora-tigers-u13a',
  PORTAL_WEB_URL: 'https://scottrepository.github.io/U13A-Tigers-2026-2027/',
  GAMES_LIBRARY_RAW_URL: 'https://raw.githubusercontent.com/ScottRepository/U13A-Tigers-2026-2027/main/games_library.json',
  TEAMSNAP_SCHEDULE_RAW_URL: 'https://raw.githubusercontent.com/ScottRepository/U13A-Tigers-2026-2027/main/teamsnap_schedule.json',
  GAMESHEET_RAW_URL: 'https://raw.githubusercontent.com/ScottRepository/U13A-Tigers-2026-2027/main/gamesheet_league_data.json',
  COACH_SMS_EMAIL: '9055055216@msg.telus.com',
  REPLY_TO_ALIAS: 'scottcarpentier+lines@gmail.com',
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

function runAllFiveMinuteTasks() {
  syncTextedLinesToFirestore();
  sendNewHomeworkEmailAlerts();
  sendPreGameCoachReminderIfDue();
  sendPostGameCoachLineCheckIfDue();
}

function setLastPromptedGameContext(gameObj) {
  if (!gameObj || !gameObj.id) return;
  try {
    PropertiesService.getScriptProperties().setProperty('LAST_PROMPTED_GAME_V1', JSON.stringify({
      id: gameObj.id,
      title: gameObj.title || 'Game',
      dateIso: gameObj.dateIso || '',
      shortLabel: gameObj.shortLabel || gameObj.title || 'Game',
      isUploadedVideo: Boolean(gameObj.isUploadedVideo),
      ts: Date.now()
    }));
  } catch (e) {}
}

function getLineupForGameFromFirestore(gameId) {
  if (!gameId) return null;
  try {
    const url = 'https://firestore.googleapis.com/v1/projects/' + CONFIG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/lineups/' + encodeURIComponent(gameId);
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) return null;
    const doc = JSON.parse(resp.getContentText());
    return fromFirestoreValue(doc.fields && doc.fields.lineup);
  } catch (e) {
    return null;
  }
}

function getLastConfirmedLineupFromFirestore() {
  try {
    const url = 'https://firestore.googleapis.com/v1/projects/' + CONFIG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/lineups';
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) return null;
    const docs = (JSON.parse(resp.getContentText()).documents || []);
    let best = null;
    let bestTime = '';
    docs.forEach(function(doc) {
      const f = doc.fields || {};
      const lu = fromFirestoreValue(f.lineup);
      if (!lu) return;
      const upd = (doc.updateTime || '');
      if (upd > bestTime) {
        bestTime = upd;
        best = { game_title: fromFirestoreValue(f.game_title) || 'Last Game', lineup: lu };
      }
    });
    return best;
  } catch (e) {
    return null;
  }
}

function formatLineupBrief(lu) {
  if (!lu) return '';
  const unit = function(u, keys) {
    if (!u) return '';
    return keys.map(function(k) { return u[k]; }).filter(Boolean).map(function(n) {
      return String(n).toUpperCase() === 'AP' ? 'AP' : '#' + n;
    }).join(' ');
  };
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
  if (hourEst < 9) return;

  const next = getNextScheduledGameInfo();
  if (!next || !next.dateIso) return;
  const todayIso = Utilities.formatDate(now, 'America/Toronto', 'yyyy-MM-dd');
  if (next.dateIso !== todayIso) return;

  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('COACH_REMINDER_SENT_' + todayIso)) return;

  const last = getLastConfirmedLineupFromFirestore();
  const linesText = last ? formatLineupBrief(last.lineup) : 'No prior lines saved.';
  const msg1 = ('Tigers Game Today vs ' + next.opponent + ' (' + next.time + '). Last lines:\n' + linesText).substring(0, 155);
  const msg2 = 'Same lines tonight? Reply "no changes", "Caleb out AP in", or text a photo or numbers.';

  MailApp.sendEmail({ to: CONFIG.COACH_SMS_EMAIL, replyTo: CONFIG.REPLY_TO_ALIAS || undefined, subject: 'Tigers Lines', body: msg1 });
  Utilities.sleep(1500);
  MailApp.sendEmail({ to: CONFIG.COACH_SMS_EMAIL, replyTo: CONFIG.REPLY_TO_ALIAS || undefined, subject: 'Tigers Lines', body: msg2 });

  setLastPromptedGameContext({
    id: 'sched_' + todayIso,
    title: todayIso + ' Tigers vs. ' + next.opponent,
    dateIso: todayIso,
    shortLabel: 'vs ' + next.opponent,
    isUploadedVideo: false
  });
  props.setProperty('COACH_REMINDER_SENT_' + todayIso, '1');
}

function parsePuckDropDecimalHour(timeStr) {
  const m = String(timeStr || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!m) return 17.0;
  let hr = parseInt(m[1], 10);
  const min = parseInt(m[2], 10) || 0;
  const ampm = m[3].toUpperCase();
  if (ampm === 'PM' && hr < 12) hr += 12;
  if (ampm === 'AM' && hr === 12) hr = 0;
  return hr + (min / 60);
}

function sendPostGameCoachLineCheckIfDue() {
  if (!CONFIG.COACH_SMS_EMAIL) return;
  const now = new Date();
  const todayIso = Utilities.formatDate(now, 'America/Toronto', 'yyyy-MM-dd');
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('POSTGAME_LINE_CHECK_SENT_' + todayIso)) return;

  const todayGame = getScheduledGameForDate(todayIso);
  if (!todayGame) return;

  const curHr = Number(Utilities.formatDate(now, 'America/Toronto', 'H')) + (Number(Utilities.formatDate(now, 'America/Toronto', 'm')) / 60);
  const startHr = parsePuckDropDecimalHour(todayGame.time);
  if (curHr < startHr + 2.0 || curHr > 22.75) return;

  const uploaded = findUploadedGameByDate(todayIso);
  const targetCtx = uploaded
    ? { id: uploaded.id, title: uploaded.title, dateIso: todayIso, shortLabel: 'vs ' + todayGame.opponent, isUploadedVideo: true }
    : { id: 'sched_' + todayIso, title: todayIso + ' Tigers vs. ' + todayGame.opponent, dateIso: todayIso, shortLabel: 'vs ' + todayGame.opponent, isUploadedVideo: false };

  const msg = ('Post-game check vs ' + todayGame.opponent + ': Did lines stay the same all game, or any P2 or P3 changes? Reply "same" or what changed!').substring(0, 155);
  MailApp.sendEmail({ to: CONFIG.COACH_SMS_EMAIL, replyTo: CONFIG.REPLY_TO_ALIAS || undefined, subject: 'Tigers Lines', body: msg });
  setLastPromptedGameContext(targetCtx);
  props.setProperty('POSTGAME_LINE_CHECK_SENT_' + todayIso, '1');
}

function sendOrangevilleLineCheckSmsNow() {
  if (!CONFIG.COACH_SMS_EMAIL) return;
  const gameId = 'game_rQMPenbJjSA';
  const existingLu = getLineupForGameFromFirestore(gameId) || {
    f1: { lw: '3', c: '9', rw: '5' },
    f2: { lw: '10', c: '23', rw: '11' },
    f3: { lw: '16', c: '18', rw: '7' },
    d1: { ld: '28', rd: '27' },
    d2: { ld: '97', rd: '21' },
    d3: { ld: '76', rd: 'AP' },
    goalie: '13'
  };
  const brief = formatLineupBrief(existingLu).replace(/\n/g, ' | ');
  const msg1 = ('Hi Coach! Verify Dec 6 Orangeville lines? ' + brief).substring(0, 155);
  const msg2 = 'Reply "good" if right, or text any fixes or P2/P3 line changes (or a photo) so we can update the game clips!';

  MailApp.sendEmail({ to: CONFIG.COACH_SMS_EMAIL, replyTo: CONFIG.REPLY_TO_ALIAS || undefined, subject: 'Tigers Lines', body: msg1 });
  Utilities.sleep(1500);
  MailApp.sendEmail({ to: CONFIG.COACH_SMS_EMAIL, replyTo: CONFIG.REPLY_TO_ALIAS || undefined, subject: 'Tigers Lines', body: msg2 });
  setLastPromptedGameContext({
    id: gameId,
    title: '2026-12-06 Tigers 1 Vs. Orangeville 11',
    dateIso: '2026-12-06',
    shortLabel: 'Dec 6 vs Orangeville',
    isUploadedVideo: true
  });
}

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

  const subsByJersey = {};
  try {
    const subResp = UrlFetchApp.fetch(baseUrl + '/homework_subscribers', { muteHttpExceptions: true });
    if (subResp.getResponseCode() === 200) {
      const subData = JSON.parse(subResp.getContentText());
      (subData.documents || []).forEach(function(doc) {
        const jersey = doc.name.split('/').pop();
        const emails = fromFirestoreValue(doc.fields && doc.fields.emails) || [];
        if (emails.length) subsByJersey[String(jersey)] = emails;
      });
    }
  } catch (e) {}

  const props = PropertiesService.getScriptProperties();
  let sentMap = {};
  try { sentMap = JSON.parse(props.getProperty('SENT_HW_ALERTS_V1') || '{}'); } catch (e) { sentMap = {}; }

  const pendingByJersey = {};
  trayClips.forEach(function(clip) {
    const players = Array.isArray(clip.assigned_players) && clip.assigned_players.length
      ? clip.assigned_players.map(String)
      : (clip.assigned_player && clip.assigned_player !== 'none' ? [String(clip.assigned_player)] : []);
    players.forEach(function(num) {
      const key = clip.id + '_' + num;
      if (sentMap[key]) return;
      if (!subsByJersey[num] || !subsByJersey[num].length) return;
      if (!pendingByJersey[num]) pendingByJersey[num] = [];
      pendingByJersey[num].push({ clip: clip, key: key });
    });
  });

  let updated = false;
  Object.keys(pendingByJersey).forEach(function(num) {
    const items = pendingByJersey[num];
    const emails = subsByJersey[num] || [];
    const pName = ROSTER[num] || ('Player #' + num);
    const webLink = CONFIG.PORTAL_WEB_URL + '?homework=1';
    const clipLinesHtml = items.map(function(it) {
      const c = it.clip;
      const note = c.coach_notes ? ('<br><em>Coach Note: ' + c.coach_notes + '</em>') : '';
      return '<li><strong>' + (c.title || 'Game Clip') + '</strong>' + note + '</li>';
    }).join('');
    const htmlBody = '<div><h3>New Tigers Video Homework for #' + num + ' ' + pName + '</h3><ul>' + clipLinesHtml + '</ul><p><a href="' + webLink + '">Open Tigers Video Hub</a></p></div>';
    emails.forEach(function(email) {
      GmailApp.sendEmail(email, 'New Tigers Video Homework for #' + num + ' ' + pName, 'Watch homework: ' + webLink, { htmlBody: htmlBody, name: 'Aurora Tigers U13A Video Hub' });
    });
    items.forEach(function(it) { sentMap[it.key] = true; });
    updated = true;
  });

  if (updated) props.setProperty('SENT_HW_ALERTS_V1', JSON.stringify(sentMap));
}

function syncTextedLinesToFirestore() {
  const threads = GmailApp.search(CONFIG.GMAIL_SEARCH_QUERY, 0, 10);
  Logger.log('Lineup search matched ' + threads.length + ' thread(s).');
  if (!threads.length) return;

  const props = PropertiesService.getScriptProperties();
  let processedIds = {};
  try { processedIds = JSON.parse(props.getProperty('PROCESSED_LINE_MSG_IDS_V1') || '{}'); } catch (e) { processedIds = {}; }

  const myEmail = String(Session.getActiveUser().getEmail() || 'scottcarpentier@gmail.com').toLowerCase();
  let updatedProcessed = false;

  threads.forEach(function(thread) {
    const messages = thread.getMessages();
    for (let mIdx = 0; mIdx < messages.length; mIdx++) {
      const msg = messages[mIdx];
      const msgId = msg.getId();
      if (processedIds[msgId]) continue;

      const fromStr = String(msg.getFrom() || '').toLowerCase();
      const toStr = String(msg.getTo() || '').toLowerCase();
      if (fromStr.indexOf(myEmail) !== -1 && toStr.indexOf('+lines') === -1) {
        processedIds[msgId] = true;
        updatedProcessed = true;
        continue;
      }

      const body = (msg.getPlainBody() || '').trim();
      const subj = (msg.getSubject() || '').trim();
      const combinedText = (subj ? (subj + '\n') : '') + body;
      const targetGame = resolveReplyTargetGame(combinedText);
      if (!targetGame || !targetGame.id) continue;

      const baseLineup = getLineupForGameFromFirestore(targetGame.id) || (getLastConfirmedLineupFromFirestore() || {}).lineup || null;
      let parsed = null;
      let sourceType = 'sms_text';

      const attachments = msg.getAttachments({ includeInlineImages: true, includeAttachments: true }) || [];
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

      const mentionsPeriodOrNatural = /\b(p2|p3|2nd|3rd|second|third|period|swap|swapped|move|moved|switch|switched|shortened|bench|actually|instead|good|correct|accurate)\b/i.test(body);
      if (!parsed && body) {
        if (mentionsPeriodOrNatural) {
          parsed = parseCoachNaturalReplyWithGemini(body, baseLineup);
          if (parsed && parsed.matchedAny) sourceType = 'sms_gemini_nl';
        }
        if (!parsed || !parsed.matchedAny) {
          parsed = parseLinesText(body);
        }
        if ((!parsed || !parsed.matchedAny) && body.length >= 3) {
          parsed = parseCoachNaturalReplyWithGemini(body, baseLineup);
          if (parsed && parsed.matchedAny) sourceType = 'sms_gemini_nl';
        }
      }

      processedIds[msgId] = true;
      updatedProcessed = true;

      if (parsed && parsed.matchedAny) {
        const triggerRescan = Boolean(targetGame.isUploadedVideo && parsed.changedFromBaseline !== false);
        writeLineupToFirestore(targetGame.id, targetGame.title, parsed.lineup, parsed.dressed, targetGame.dateIso, sourceType, parsed.periodChanges || '', triggerRescan);
        thread.markRead();
        const brief = formatLineupBrief(parsed.lineup).replace(/\n/g, ' | ');
        Logger.log('SUCCESS: Saved lines for ' + targetGame.title + ' -> ' + brief);
        if (CONFIG.COACH_SMS_EMAIL) {
          const pNote = parsed.periodChanges ? (' | P2/P3: ' + parsed.periodChanges) : '';
          const confirmTxt = ('Saved for ' + (targetGame.shortLabel || targetGame.title) + ': ' + brief + pNote).substring(0, 155);
          MailApp.sendEmail({ to: CONFIG.COACH_SMS_EMAIL, replyTo: CONFIG.REPLY_TO_ALIAS || undefined, subject: 'Tigers Lines', body: confirmTxt });
        }
        // If this is a pre-game lineup (not a past game post-check), send Coach an opposing team scouting + AI game plan!
        const todayIso = Utilities.formatDate(new Date(), 'America/Toronto', 'yyyy-MM-dd');
        if (!parsed.periodChanges && (!targetGame.dateIso || targetGame.dateIso >= todayIso)) {
          sendPreGameOpponentScoutToCoach(targetGame, msg.getFrom());
        }
      } else {
        Logger.log('Skipped message ' + msgId + ' from ' + fromStr);
      }
    }
  });

  if (updatedProcessed) {
    const keys = Object.keys(processedIds);
    if (keys.length > 150) {
      const trimmed = {};
      keys.slice(keys.length - 150).forEach(function(k) { trimmed[k] = true; });
      processedIds = trimmed;
    }
    props.setProperty('PROCESSED_LINE_MSG_IDS_V1', JSON.stringify(processedIds));
  }
}

function findOpponentScoutingEntry(opponentHint) {
  try {
    const resp = UrlFetchApp.fetch(CONFIG.GAMESHEET_RAW_URL, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) return null;
    const data = JSON.parse(resp.getContentText());
    const teams = data.teams || {};
    const cleanHint = String(opponentHint || '').replace(/^vs\.?\s+/i, '').toLowerCase().trim();
    const words = cleanHint.split(/\s+/).filter(function(w) { return w.length >= 3 && w !== 'tigers' && w !== 'u13a'; });
    const keys = Object.keys(teams);
    for (let i = 0; i < keys.length; i++) {
      const t = teams[keys[i]];
      const hay = (String(t.teamName || '') + ' ' + String(t.shortName || '')).toLowerCase();
      if (words.some(function(w) { return hay.indexOf(w) !== -1; })) {
        return t;
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

function sendPreGameOpponentScoutToCoach(targetGame, senderFromHeader) {
  const oppHint = targetGame.shortLabel || targetGame.title || '';
  const opp = findOpponentScoutingEntry(oppHint);
  if (!opp) return;

  const rec = opp.record || {};
  const st = opp.stats || {};
  const sp = opp.specialTeams || {};
  const h2h = opp.headToHead || {};
  const danger = Array.isArray(opp.dangerPlayers) && opp.dangerPlayers.length ? opp.dangerPlayers[0] : null;
  const recent = Array.isArray(opp.last5Games)
    ? opp.last5Games.slice(0, 3).map(function(g) { return (g.result || '') + ' ' + (g.score || '') + ' vs ' + (g.opp || ''); }).join(', ')
    : '';

  const statsLine = (opp.shortName || opp.teamName) + ' (' + (rec.w || 0) + '-' + (rec.l || 0) + '-' + (rec.t || 0) + ', ' + (rec.pts || 0) + 'pts): GF ' + (st.gf || 0) + ' GA ' + (st.ga || 0) + ' | PP ' + (sp.ppPct || '-') + ' PK ' + (sp.pkPct || '-') + ' | PIM/G ' + (st.pimPg || '-');

  let aiSummary = '';
  try {
    const aiPrompt =
      'You are an assistant hockey coach for Aurora Tigers U13A. Write a concise 1-sentence tactical scouting summary (max 145 characters, plain text, no URLs) of what to expect vs ' + opp.teamName + '.\n' +
      'Stats: ' + statsLine + '\n' +
      'Tendency: ' + (sp.tendency || '') + '\n' +
      (h2h.summary ? ('Last H2H: ' + h2h.summary + '\n') : '') +
      (danger ? ('Top Scorer: ' + danger.name + ' (' + danger.pts + 'pts): ' + danger.threat + '\n') : '') +
      (recent ? ('Recent: ' + recent + '\n') : '') +
      'Return JSON: {"summary":"..."}';
    const aiRes = callGeminiJson(aiPrompt, null);
    if (aiRes && aiRes.summary) aiSummary = String(aiRes.summary).trim();
  } catch (e) {}

  if (!aiSummary) {
    aiSummary = (Array.isArray(opp.coachKeys) && opp.coachKeys[0]) ? opp.coachKeys[0] : (sp.tendency || 'Stay disciplined and win slot battles.');
  }

  // Send SMS segments (<155 chars each, no URLs) to Coach Telus phone
  if (CONFIG.COACH_SMS_EMAIL) {
    Utilities.sleep(1500);
    MailApp.sendEmail({
      to: CONFIG.COACH_SMS_EMAIL,
      replyTo: CONFIG.REPLY_TO_ALIAS || undefined,
      subject: 'Tigers Scout',
      body: ('SCOUT: ' + statsLine).substring(0, 155)
    });
    Utilities.sleep(1500);
    MailApp.sendEmail({
      to: CONFIG.COACH_SMS_EMAIL,
      replyTo: CONFIG.REPLY_TO_ALIAS || undefined,
      subject: 'Tigers Scout',
      body: ('AI PLAN: ' + aiSummary).substring(0, 155)
    });
  }

  // If Coach emailed from a regular email address (e.g. johnbarfitt@rogers.com), also send full formatted scout email!
  const fromEmailMatch = String(senderFromHeader || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  const replyEmail = fromEmailMatch ? fromEmailMatch[0].toLowerCase() : '';
  if (replyEmail && replyEmail.indexOf('msg.telus.com') === -1 && replyEmail.indexOf('scottcarpentier') === -1) {
    const fullEmailBody =
      'Pre-Game Scouting Report: ' + opp.teamName + '\n' +
      'Record: ' + (rec.w || 0) + 'W - ' + (rec.l || 0) + 'L - ' + (rec.t || 0) + 'T (' + (rec.pts || 0) + ' pts)\n' +
      'Goals For / Against: ' + (st.gf || 0) + ' GF / ' + (st.ga || 0) + ' GA (' + (st.diff || '0') + ')\n' +
      'Special Teams: PP ' + (sp.ppPct || '-') + ' (' + (sp.ppGoals || 0) + '/' + (sp.ppOpps || 0) + ') | PK ' + (sp.pkPct || '-') + ' | PIM/G: ' + (st.pimPg || '-') + '\n' +
      (h2h.summary ? ('Head-to-Head: ' + h2h.summary + '\n') : '') +
      (danger ? ('Watch Out For: ' + danger.name + ' (' + danger.g + 'G, ' + danger.a + 'A, ' + danger.pts + ' PTS) - ' + danger.threat + '\n') : '') +
      (recent ? ('Recent Games: ' + recent + '\n') : '') +
      '\nAI Game Plan:\n' + aiSummary + '\n\n' +
      ((Array.isArray(opp.coachKeys) && opp.coachKeys.length) ? ('Keys to the Game:\n- ' + opp.coachKeys.join('\n- ')) : '');
    MailApp.sendEmail({
      to: replyEmail,
      replyTo: CONFIG.REPLY_TO_ALIAS || undefined,
      subject: 'Tigers Pre-Game Scout: ' + opp.teamName,
      body: fullEmailBody
    });
  }
}

function callGeminiJson(promptText, inlineImagePart) {
  const apiKey = CONFIG.GEMINI_API_KEY || PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '';
  if (!apiKey) return null;
  const parts = [{ text: promptText }];
  if (inlineImagePart) parts.push(inlineImagePart);
  const payload = {
    contents: [{ parts: parts }],
    generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
  };
  const models = ['gemini-3.5-flash', 'gemini-3.5-flash-lite'];
  for (let m = 0; m < models.length; m++) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + models[m] + ':generateContent?key=' + encodeURIComponent(apiKey);
    const resp = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true });
    if (resp.getResponseCode() === 200) {
      const data = JSON.parse(resp.getContentText());
      const rawJson = (((data.candidates || [])[0] || {}).content || {}).parts[0].text || '{}';
      return JSON.parse(rawJson);
    }
  }
  return null;
}

function parseCoachNaturalReplyWithGemini(rawText, baseLineup) {
  const fallbackBase = baseLineup || {
    f1: { lw: '3', c: '9', rw: '5' },
    f2: { lw: '10', c: '23', rw: '11' },
    f3: { lw: '16', c: '18', rw: '7' },
    d1: { ld: '28', rd: '27' },
    d2: { ld: '97', rd: '21' },
    d3: { ld: '76', rd: 'AP' },
    goalie: '13'
  };
  const cleanLower = String(rawText || '').trim().toLowerCase();
  if (/^(good|looks good|all good|yes|yep|yup|correct|accurate|same|same all game|no changes|unchanged)[.!?\s]*$/.test(cleanLower)) {
    const dSet = [];
    ['f1', 'f2', 'f3', 'd1', 'd2', 'd3'].forEach(function(u) {
      Object.values(fallbackBase[u] || {}).forEach(function(v) { if (ROSTER[String(v)]) dSet.push(Number(v)); });
    });
    if (ROSTER[String(fallbackBase.goalie)]) dSet.push(Number(fallbackBase.goalie));
    return { matchedAny: true, lineup: fallbackBase, dressed: dSet, periodChanges: '', changedFromBaseline: false };
  }
  try {
    const rosterLines = Object.keys(ROSTER).map(function(num) { return '#' + num + ' ' + ROSTER[num]; }).join(', ');
    const prompt =
      'Parse this hockey coach message updating lines for Aurora Tigers U13A.\n' +
      'Official Roster: ' + rosterLines + '.\n' +
      'Baseline Lineup JSON: ' + JSON.stringify(fallbackBase) + '\n' +
      'Coach Message: "' + rawText + '"\n' +
      '1. Apply starting lineup fixes or absences/APs to produce Period 1 lineup (use exact jersey strings from Roster, or "AP").\n' +
      '2. Summarize any Period 2 or Period 3 changes in periodChanges (e.g. "P2: #23 moved to L1 RW").\n' +
      '3. Set isLineupMessage true if about hockey lines/players, false otherwise.\n' +
      '4. Set changedFromBaseline false ONLY if zero changes, else true.\n' +
      'Return JSON: {"isLineupMessage":true,"changedFromBaseline":true,"periodChanges":"","lineup":{"f1":{"lw":"","c":"","rw":""},"f2":{"lw":"","c":"","rw":""},"f3":{"lw":"","c":"","rw":""},"d1":{"ld":"","rd":""},"d2":{"ld":"","rd":""},"d3":{"ld":"","rd":""},"goalie":"13"}}';
    const parsed = callGeminiJson(prompt, null);
    if (!parsed || !parsed.isLineupMessage || !parsed.lineup) return null;
    const lu = parsed.lineup;
    const dressedSet = {};
    ['f1', 'f2', 'f3', 'd1', 'd2', 'd3'].forEach(function(u) {
      Object.values(lu[u] || {}).forEach(function(v) {
        const clean = String(v || '').trim();
        if (ROSTER[clean]) dressedSet[clean] = Number(clean);
      });
    });
    const gNum = String(lu.goalie || '13').replace(/[^0-9]/g, '') || '13';
    lu.goalie = gNum;
    if (ROSTER[gNum]) dressedSet[gNum] = Number(gNum);
    return {
      matchedAny: true,
      lineup: lu,
      dressed: Object.values(dressedSet),
      periodChanges: String(parsed.periodChanges || '').trim(),
      changedFromBaseline: Boolean(parsed.changedFromBaseline)
    };
  } catch (e) {
    Logger.log('Gemini NL parse error: ' + e);
    return null;
  }
}

function parseLineupImageWithGemini(attachmentBlob) {
  try {
    const mimeType = attachmentBlob.getContentType() || 'image/jpeg';
    const b64 = Utilities.base64Encode(attachmentBlob.getBytes());
    const rosterLines = Object.keys(ROSTER).map(function(num) { return '#' + num + ' ' + ROSTER[num]; }).join(', ');
    const prompt =
      'Extract the hockey game lineup from this screenshot or photo for Aurora Tigers U13A.\n' +
      'Official Roster: ' + rosterLines + '.\n' +
      'Map names or numbers to exact jersey strings from Roster, or "AP" for affiliate players.\n' +
      'Return JSON: {"f1":{"lw":"","c":"","rw":""},"f2":{"lw":"","c":"","rw":""},"f3":{"lw":"","c":"","rw":""},"d1":{"ld":"","rd":""},"d2":{"ld":"","rd":""},"d3":{"ld":"","rd":""},"goalie":"13"}';
    const lu = callGeminiJson(prompt, { inline_data: { mime_type: mimeType, data: b64 } });
    if (!lu) return null;
    const lineup = {
      f1: lu.f1 || { lw: '', c: '', rw: '' },
      f2: lu.f2 || { lw: '', c: '', rw: '' },
      f3: lu.f3 || { lw: '', c: '', rw: '' },
      d1: lu.d1 || { ld: '', rd: '' },
      d2: lu.d2 || { ld: '', rd: '' },
      d3: lu.d3 || { ld: '', rd: '' },
      goalie: String(lu.goalie || '13').replace(/[^0-9]/g, '') || '13'
    };
    const dressedSet = {};
    let count = 0;
    ['f1', 'f2', 'f3', 'd1', 'd2', 'd3'].forEach(function(u) {
      Object.values(lineup[u] || {}).forEach(function(v) {
        const clean = String(v || '').trim();
        if (ROSTER[clean]) { dressedSet[clean] = Number(clean); count++; }
        else if (clean.toUpperCase() === 'AP') { count++; }
      });
    });
    if (ROSTER[lineup.goalie]) dressedSet[lineup.goalie] = Number(lineup.goalie);
    return { matchedAny: count >= 3, lineup: lineup, dressed: Object.values(dressedSet) };
  } catch (e) {
    Logger.log('Image parse error: ' + e);
    return null;
  }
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
  const dressedMap = {};
  let matchedAny = false;

  const resolveTokens = function(txt) {
    const out = [];
    const cleaned = String(txt || '').split('/').join(' ').replace(/[#,:;-]+/g, ' ').trim();
    const tokens = cleaned ? cleaned.split(/\s+/) : [];
    tokens.forEach(function(tok) {
      if (!tok) return;
      if (ROSTER[tok]) { out.push(tok); return; }
      if (tok.toUpperCase() === 'AP') { out.push('AP'); return; }
      const lower = tok.toLowerCase();
      const nums = Object.keys(ROSTER);
      for (let i = 0; i < nums.length; i++) {
        const num = nums[i];
        const parts = ROSTER[num].toLowerCase().split(/\s+/);
        if (lower.length >= 3 && parts.some(function(p) { return p.indexOf(lower) === 0; })) {
          out.push(num);
          break;
        }
      }
    });
    return out;
  };

  String(rawText || '').split(/[\r\n|]+/).forEach(function(line) {
    const clean = line.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    const stripped = clean.replace(/^(line\s*\d|l\d|pair\s*\d|d\d|goalie|g)\b/i, '');
    const ids = resolveTokens(stripped);
    ids.forEach(function(id) { if (ROSTER[String(id)]) dressedMap[String(id)] = Number(id); });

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

  return { matchedAny: matchedAny, lineup: lineup, dressed: Object.values(dressedMap) };
}

function resolveReplyTargetGame(rawText) {
  const lower = String(rawText || '').toLowerCase();
  try {
    const resp = UrlFetchApp.fetch(CONFIG.GAMES_LIBRARY_RAW_URL, { muteHttpExceptions: true });
    if (resp.getResponseCode() === 200) {
      const games = (JSON.parse(resp.getContentText()).games || []);
      for (let i = 0; i < games.length; i++) {
        const g = games[i];
        const oppWord = String(g.opponent || '').toLowerCase().split(/\s+/)[0];
        if (oppWord && oppWord.length >= 4 && lower.indexOf(oppWord) !== -1) {
          return { id: g.id, title: g.title, dateIso: g.date || '', shortLabel: g.opponent || g.title, isUploadedVideo: true };
        }
      }
    }
  } catch (e) {}

  try {
    const rawCtx = PropertiesService.getScriptProperties().getProperty('LAST_PROMPTED_GAME_V1');
    if (rawCtx) {
      const ctx = JSON.parse(rawCtx);
      if (ctx && ctx.id && (Date.now() - Number(ctx.ts || 0) < 36 * 3600 * 1000)) {
        return ctx;
      }
    }
  } catch (e) {}

  return getTargetGameInfo();
}

function findUploadedGameByDate(dateIso) {
  try {
    const resp = UrlFetchApp.fetch(CONFIG.GAMES_LIBRARY_RAW_URL, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) return null;
    const games = (JSON.parse(resp.getContentText()).games || []);
    return games.find(function(g) { return String(g.date || '') === String(dateIso); }) || null;
  } catch (e) {
    return null;
  }
}

function getScheduledGameForDate(targetDateIso) {
  try {
    const resp = UrlFetchApp.fetch(CONFIG.TEAMSNAP_SCHEDULE_RAW_URL, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) return null;
    const data = JSON.parse(resp.getContentText());
    const match = (data.events || []).find(function(e) { return e.eventType !== 'practice' && String(e.dateIso || '') === String(targetDateIso); });
    if (!match) return null;
    return { opponent: match.opponent || match.title || 'Opponent', time: match.time || match.date || '5:00 PM', dateIso: match.dateIso };
  } catch (e) {
    return null;
  }
}

function getTargetGameInfo() {
  try {
    const resp = UrlFetchApp.fetch(CONFIG.GAMES_LIBRARY_RAW_URL);
    const data = JSON.parse(resp.getContentText());
    const games = data.games || [];
    const pending = games.find(function(g) { return String(g.ai_engine || '').indexOf('Pending') !== -1; });
    if (pending) {
      return { id: pending.id, title: pending.title, dateIso: pending.date || '', shortLabel: pending.opponent || pending.title, isUploadedVideo: true };
    }
    const nextSched = getNextScheduledGameInfo();
    if (nextSched && nextSched.dateIso) {
      return {
        id: 'sched_' + nextSched.dateIso,
        title: nextSched.dateIso + ' Tigers vs. ' + nextSched.opponent,
        dateIso: nextSched.dateIso,
        shortLabel: 'vs ' + nextSched.opponent,
        isUploadedVideo: false
      };
    }
    const target = games[0];
    return target ? { id: target.id, title: target.title, dateIso: target.date || '', shortLabel: target.opponent || target.title, isUploadedVideo: true } : null;
  } catch (e) {
    return null;
  }
}

function getNextScheduledGameInfo() {
  try {
    const resp = UrlFetchApp.fetch(CONFIG.TEAMSNAP_SCHEDULE_RAW_URL);
    const data = JSON.parse(resp.getContentText());
    const todayIso = Utilities.formatDate(new Date(), 'America/Toronto', 'yyyy-MM-dd');
    const events = (data.events || []).filter(function(e) { return e.eventType !== 'practice' && e.dateIso && e.dateIso >= todayIso; });
    events.sort(function(a, b) { return String(a.dateIso).localeCompare(String(b.dateIso)); });
    const upcoming = events[0];
    if (!upcoming) return null;
    return { opponent: upcoming.opponent || upcoming.title || 'Opponent', time: upcoming.time || upcoming.date || 'Game Time', dateIso: upcoming.dateIso || '' };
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
    Object.keys(fields).forEach(function(k) { out[k] = fromFirestoreValue(fields[k]); });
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
    Object.keys(val).forEach(function(k) { fields[k] = toFirestoreValue(val[k]); });
    return { mapValue: { fields: fields } };
  }
  return { stringValue: String(val) };
}

function writeLineupToFirestore(gameId, gameTitle, lineup, dressed, dateIso, sourceType, periodChanges, triggerRescan) {
  const allIds = Object.keys(ROSTER).map(Number);
  const scratches = dressed.length >= 5 ? allIds.filter(function(id) { return dressed.indexOf(id) === -1; }) : [];
  const docUrl = 'https://firestore.googleapis.com/v1/projects/' + CONFIG.FIREBASE_PROJECT_ID + '/databases/(default)/documents/lineups/' + encodeURIComponent(gameId);

  const fieldsObj = {
    game_id: { stringValue: gameId },
    game_title: { stringValue: gameTitle || 'Game' },
    verified_by_coach: { booleanValue: true },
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
  if (dateIso) fieldsObj.date_iso = { stringValue: String(dateIso) };
  if (periodChanges) fieldsObj.period_changes = { stringValue: String(periodChanges) };
  if (triggerRescan) {
    fieldsObj.rescan_requested = { booleanValue: true };
    fieldsObj.rescan_after = { stringValue: new Date(Date.now() + 2 * 60 * 1000).toISOString() };
  }

  UrlFetchApp.fetch(docUrl, {
    method: 'patch',
    contentType: 'application/json',
    payload: JSON.stringify({ fields: fieldsObj })
  });
}
