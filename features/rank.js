const { sendToChats, safeReply, chat_db, openDatabase } = require("../core/helper")
const { LEAGUES, FINISHED, LIVE, getStandings } = require("../core/mu-standings")

// How long to wait for ESPN's table to count a match that just finished.
const TABLE_WAIT = 2 * 60 * 60 * 1000

const rank_db = openDatabase("./rank.json")

function escapeHtml(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function signed(number) {
    return number > 0 ? `+${number}` : `${number}`
}

function formatDate(match) {
    const date = new Date(match.date)
    const day = date.toLocaleDateString("id-ID", {
        timeZone: "Asia/Jakarta", weekday: "short", day: "numeric", month: "short"
    })
    if (!match.dateKnown) return day

    const time = date.toLocaleString("en-US", {
        timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    })
    return `${day} ${time} WIB`
}

// Leader, then the rows around United.
function formatTable(table) {
    const index = table.rows.indexOf(table.me)
    const from = Math.max(0, Math.min(index - 2, table.rows.length - 5))
    const line = row => (row === table.me ? "▶" : " ") +
        `${String(row.rank).padStart(2)} ${row.team.slice(0, 13).padEnd(13)}` +
        `${String(row.played).padStart(3)}${signed(row.goalDifference).padStart(4)}${String(row.points).padStart(4)}`

    const lines = [` ${"#".padStart(2)} ${"Tim".padEnd(13)}${"M".padStart(3)}${"SG".padStart(4)}${"Pts".padStart(4)}`]
    if (from > 0) lines.push(line(table.rows[0]))
    if (from > 1) lines.push("  ⋯")
    table.rows.slice(from, from + 5).forEach(row => lines.push(line(row)))

    return `<pre>${escapeHtml(lines.join("\n"))}</pre>`
}

function formatRecord(row) {
    return `${row.points} poin dari ${row.played} match (${row.wins}M ${row.draws}S ${row.losses}K)`
}

function leagueComment({ rows, me }) {
    const isRelegated = row => /relegation/i.test(row.zone || "")

    if (me.played === 0) return "Musimnya belum mulai nih 😴"

    if (isRelegated(me)) {
        const safe = rows.filter(row => !isRelegated(row)).pop()
        const gap = safe ? safe.points - me.points : 0
        return `🔻 ZONA DEGRADASI 😭 ${gap > 0 ? `kurang ${gap} poin dari zona aman` : "kalah selisih gol doang"}`
    }

    if (me === rows[0]) {
        return `👑 PUNCAK KLASEMEN!! Unggul ${me.points - rows[1].points} poin dari ${escapeHtml(rows[1].team)}`
    }

    const parts = []
    if (me.zone) parts.push(`✨ Zona ${escapeHtml(me.zone)}`)
    parts.push(`${rows[0].points - me.points} poin dari puncak`)

    const target = rows.filter(row => row.rank < me.rank && row.zone && row.zone !== me.zone).pop()
    if (!me.zone && target) parts.push(`${target.points - me.points} poin dari zona ${escapeHtml(target.zone)}`)

    const danger = rows.find(isRelegated)
    if (!me.zone && danger) parts.push(`${me.points - danger.points} poin di atas zona degradasi`)

    return parts.join("\n")
}

function formatLeague(table) {
    return `🏴󠁧󠁢󠁥󠁮󠁧󠁿 <b>${escapeHtml(table.name)}</b>\n` +
        `MU peringkat <b>${table.me.rank}</b> dari ${table.rows.length}\n` +
        `${formatRecord(table.me)}\n` +
        `${leagueComment(table)}\n` +
        formatTable(table)
}

const LEAGUE_PHASE_ZONES = [
    [/round of 16/i, "✅ Posisi lolos langsung ke 16 besar"],
    [/play-?offs/i, "⚠️ Posisi playoff"],
    [/eliminated/i, "❌ Posisi tersingkir"],
]

function leaguePhaseZone(zone) {
    const found = LEAGUE_PHASE_ZONES.find(([pattern]) => pattern.test(zone || ""))
    return found ? found[1] : ""
}

function formatScore(match) {
    const penalties = match.penaltiesFor !== null && match.penaltiesAgainst !== null
        ? ` (pen ${match.penaltiesFor}-${match.penaltiesAgainst})`
        : ""
    return `${match.scored}-${match.conceded}${penalties}`
}

function formatTie(legs) {
    const opponent = `vs ${escapeHtml(legs[0].opponent)}`
    const finished = legs.filter(leg => leg.state === FINISHED && !leg.postponed)

    if (legs[0].twoLegs && finished.length === 2) {
        const sum = field => finished.reduce((total, leg) => total + leg[field], 0)
        const last = finished[1]
        const penalties = last.penaltiesFor !== null ? ` (pen ${last.penaltiesFor}-${last.penaltiesAgainst})` : ""
        return `${opponent} agg ${sum("scored")}-${sum("conceded")}${penalties}`
    }

    const details = legs.map((leg, i) => {
        const label = leg.twoLegs || legs.length > 1 ? `leg ${i + 1} ` : ""
        if (leg.postponed) return `${label}ditunda`
        if (leg.state === FINISHED) return `${label}${formatScore(leg)}`
        if (leg.state === LIVE) return `${label}🔴 ${formatScore(leg)}`
        return `${label}(${leg.isHome ? "H" : "A"}) ${formatDate(leg)}`
    })
    return `${opponent} ${details.join(", ")}`
}

const ROUND_ICONS = { won: "✅", lost: "❌", open: "⏳", draw: "⏳", bye: "⏭️", future: "▫️" }

function formatRound(round, isLast) {
    const detail = round.status === "bye" ? "lolos langsung"
        : round.status === "draw" ? "nunggu undian"
        : round.legs.length > 0 ? formatTie(round.legs)
        : ""

    return `${isLast ? "└" : "├"} ${ROUND_ICONS[round.status]} ${escapeHtml(round.stage)}` +
        (detail ? `\n${isLast ? "   " : "│ "}   ${detail}` : "")
}

function formatRun(run) {
    const { table } = run
    const lines = [`🏆 <b>${escapeHtml(run.name)}</b>`]

    if (table && !run.leaguePhaseOver) {
        lines.push(`League Phase: peringkat <b>${table.me.rank}</b> dari ${table.rows.length}`)
        lines.push(formatRecord(table.me))
        const zone = leaguePhaseZone(table.me.zone)
        if (zone) lines.push(zone)
        return `${lines.join("\n")}\n${formatTable(table)}`
    }

    if (table) lines.push(`League Phase: finis peringkat ${table.me.rank} dari ${table.rows.length}`)
    run.rounds.forEach((round, i) => lines.push(formatRound(round, i === run.rounds.length - 1)))

    if (run.champion) lines.push("🎉 JUARAAA!! GLORY GLORY MAN UNITED 🎉")
    else if (run.eliminated) lines.push("Udah tersingkir 😔")

    return lines.join("\n")
}

function formatRank({ league, runs }) {
    const sections = []
    if (league) sections.push(formatLeague(league))
    // Still in it first, already knocked out last.
    runs.filter(run => !run.eliminated).concat(runs.filter(run => run.eliminated))
        .forEach(run => sections.push(formatRun(run)))

    return sections.length > 0 ? `📊 <b>POSISI MU SEKARANG</b>\n\n${sections.join("\n\n")}` : null
}

async function sendRank(ctx) {
    try {
        const message = formatRank(await getStandings())
        safeReply(ctx, message || "Belum ada klasemen nih, coba lagi nanti ya.", { parse_mode: "HTML" })
    } catch (error) {
        console.log("[rank] Failed to fetch standings:", error.message)
        safeReply(ctx, "Gagal ambil data klasemen, coba lagi nanti ya.")
    }
}

// Called when a result goes out. Saved to disk so a restart in between does
// not lose the update.
function queueRankUpdate(match) {
    if (LEAGUES.includes(match.leagueSlug)) rank_db.set("pending", { matchId: match.id, since: Date.now() })
}

// Send the queued update once the table includes the match that triggered it,
// so subscribers never get the pre-match position. Retried on every cron tick.
async function sendPendingRank(bot) {
    const pending = rank_db.get("pending")
    if (!pending) return

    try {
        const standings = await getStandings()
        const { league, leagueMatchesPlayed } = standings
        const upToDate = league && league.me.played >= leagueMatchesPlayed

        if (!upToDate && Date.now() - pending.since < TABLE_WAIT) {
            console.log("[rank] Table does not include the last match yet, waiting")
            return
        }

        const message = formatRank(standings)
        rank_db.delete("pending")
        if (!message) return

        const listChat = chat_db.get("list") || []
        console.log(`[rank] Broadcasting to ${listChat.length} chats`)
        await sendToChats(bot, listChat, upToDate ? message : `${message}\n\n<i>Klasemennya mungkin belum keupdate ya</i>`, { parse_mode: "HTML" })
    } catch (error) {
        console.log("[rank] Failed to send rank update:", error.message)
    }
}

module.exports = { sendRank, queueRankUpdate, sendPendingRank, formatRank, formatRun }
