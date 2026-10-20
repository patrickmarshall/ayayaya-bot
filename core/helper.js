const fetch = require("node-fetch")
const fs = require("fs")
const nodePath = require("path")

const apiKey = process.env.OPENAI_API_KEY

async function getData(url = '') {
  const response = await fetch(url)
  return response.json()
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function addZero(i) {
  if (i < 10) {
    i = "0" + i;
  }
  return i;
}

function daysToString(date) {
  const daysOfWeek = ['Sunday', 'Monday','Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  return daysOfWeek[date.getDay()]
}

function msToTime(s) {
  // let seconds = (ms / 1000).toFixed(1);
  // let minutes = (ms / (1000 * 60)).toFixed(1);
  // let hours = (ms / (1000 * 60 * 60)).toFixed(1);
  // let days = (ms / (1000 * 60 * 60 * 24)).toFixed(1);
  // if (seconds < 60) return seconds + " Sec";
  // else if (minutes < 60) return minutes + " Min";
  // else if (hours < 24) return hours + " Hrs";
  // else return days + " Days"
  // Pad to 2 or 3 digits, default is 2
  function pad(n, z) {
    z = z || 2;
    return ('00' + n).slice(-z);
  }

  var result = ""

  var ms = s % 1000
  s = (s - ms) / 1000
  var secs = s % 60
  s = (s - secs) / 60
  var mins = s % 60
  s = (s - mins) / 60
  var hours = s % 24
  var days = (s - hours) / 24

  if (days > 0) {
    result += `${days} hari `
  } 
  if (hours > 0) {
    result += `${hours} jam `
  }
  if (mins > 0) {
    result += `${mins} menit`
  }

  return result
}

// Telegram rejects a send when the user has blocked the bot, deleted the chat,
// or the group has been upgraded to a supergroup (new chat id). Unhandled, that
// rejection takes the whole process down mid-broadcast, so every chat after the
// bad one never gets the message. Swallow it per chat and keep going.
function sendToChats(bot, chatIds, message, options = undefined) {
  return Promise.all(chatIds.map(chatId =>
    bot.telegram.sendMessage(chatId, message, options).catch(error => {
      const description = (error.response && error.response.description) || error.message
      console.log(`[send] Skipped chat ${chatId}: ${description}`)
    })
  ))
}

// Same hazard as sendToChats, on the reply path: a reply to a chat that has
// blocked the bot (or a network timeout talking to Telegram) rejects, and an
// unhandled rejection takes the process down.
function safeReply(ctx, message, options = undefined) {
  return Promise.resolve(ctx.reply(message, options)).catch(error => {
    const description = (error.response && error.response.description) || error.message
    console.log(`[send] Reply to chat ${ctx.chat && ctx.chat.id} failed: ${description}`)
  })
}

function getCurrentDate() {
  const currentDate = new Date();
  const year = currentDate.getFullYear();
  const month = String(currentDate.getMonth() + 1).padStart(2, '0'); // Months are zero-based
  const day = String(currentDate.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function promptOpenAI(prompt) {
  const url = 'https://api.openai.com/v1/chat/completions';
  const data = {
      model: 'gpt-4o-mini',
      messages: [
          {
              role: 'user',
              content: prompt,
          },
      ],
  };

  try {
      const response = await fetch(url, {
          headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify(data),
          method: 'POST',
          mode: 'cors',
      });

      if (!response.ok) {
          throw new Error(`HTTP error! Status: ${response.status}`);
      }

      const result = await response.json();
      return result.choices[0].message.content;

  } catch (error) {
      console.error('Error fetching chat completion:', error);
      return null; // Return null if there was an error, handle accordingly
  }
}

const Database = require("easy-json-database")

// easy-json-database's own snapshot option is broken: makeSnapshot() shadows
// the `path` module with its string parameter and then calls path.join() on
// it, throwing TypeError inside a bare setInterval — which kills the process.
// 289 of those in the pm2 error log, and ./backups/ was still empty, so the
// feature has never once produced a backup. This replaces it.
const SNAPSHOT_INTERVAL = 24 * 60 * 60 * 1000
const SNAPSHOT_KEEP = 7

function startSnapshots(jsonFilePath, folder = "./backups/", interval = SNAPSHOT_INTERVAL) {
  const timer = setInterval(() => {
    try {
      if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true })
      if (!fs.existsSync(jsonFilePath)) return

      const name = nodePath.basename(jsonFilePath, ".json")
      const stamp = new Date().toISOString().slice(0, 10)
      fs.copyFileSync(jsonFilePath, nodePath.join(folder, `${name}-${stamp}.json`))

      // Keep only the newest few snapshots per database.
      fs.readdirSync(folder)
        .filter(file => file.startsWith(`${name}-`) && file.endsWith(".json"))
        .sort()
        .slice(0, -SNAPSHOT_KEEP)
        .forEach(file => fs.unlinkSync(nodePath.join(folder, file)))
    } catch (error) {
      console.log(`[snapshot] ${jsonFilePath} failed: ${error.message}`)
    }
  }, interval)

  if (timer.unref) timer.unref()
  return timer
}

// Use this instead of `new Database(path, { snapshots: ... })`.
function openDatabase(jsonFilePath, folder = "./backups/") {
  const db = new Database(jsonFilePath)
  startSnapshots(jsonFilePath, folder)
  return db
}


const chat_db = openDatabase("./chatlist.json")

module.exports = { 
  getCurrentDate,
  sendToChats,
  safeReply,
  openDatabase,
  startSnapshots,
  getData, 
  sleep, 
  addZero, 
  msToTime, 
  daysToString,
  promptOpenAI,
  chat_db
}