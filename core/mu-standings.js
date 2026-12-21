// Where Manchester United stand in every competition they are in: the league
// table, plus the cup and European runs. Same ESPN source as core/mu-matches.js.
const fetch = require("node-fetch")
const { MU_TEAM_ID, fetchEvents } = require("./mu-matches")

// Checked in order, so /rank keeps working if United ever go down.
const LEAGUES = ["eng.1", "eng.2"]

const FINISHED = "post"
const LIVE = "in"

async function fetchJson(url) {
    // No browser user agent on purpose, see fetchEvents in mu-matches.js.
    const response = await fetch(url, { headers: { "accept": "application/json" } })
    if (!response.ok) throw new Error(`ESPN responded ${response.status} for ${url}`)
    return response.json()
}

function cleanName(name) {
    return (name || "").replace(/^(\d{4}-\d{2} )?English /, "")
}

function toRow(entry) {
    const stat = name => {
        const found = (entry.stats || []).find(item => item.name === name)
        return found && typeof found.value === "number" ? found.value : 0
    }

    return {
        teamId: entry.team.id,
        team: entry.team.shortDisplayName || entry.team.displayName,
        rank: stat("rank"),
        played: stat("gamesPlayed"),
        wins: stat("wins"),
        draws: stat("ties"),
        losses: stat("losses"),
        goalDifference: stat("pointDifferential"),
        points: stat("points"),
        zone: (entry.note && entry.note.description) || null,
    }
}

// The table `teamId` is in, or null when they are not in this competition.
async function getTable(slug, teamId = MU_TEAM_ID) {
    const data = await fetchJson(`https://site.api.espn.com/apis/v2/sports/soccer/${slug}/standings`)

    for (const group of data.children || []) {
        const rows = ((group.standings && group.standings.entries) || [])
            .map(toRow)
            .sort((a, b) => a.rank - b.rank)
        const me = rows.find(row => row.teamId === teamId)
        if (me) return { slug, name: cleanName(data.name), rows, me }
    }

    return null
}

async function getLeagueTable() {
    for (const slug of LEAGUES) {
        const table = await getTable(slug)
        if (table) return table
    }
    return null
}

// ESPN calls the same round "Rd of 16" in the calendar and "Round of 16" on
// the match.
function stageName(name) {
    return (name || "").replace(/^Rd /, "Round ")
}

function isLeaguePhase(stage) {
    return /league phase|group/i.test(stage)
}

// Rounds of a competition in order, e.g. ["Third Round", ..., "Final"].
async function getStages(slug) {
    const data = await fetchJson(`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/scoreboard`)
    const calendar = (data.leagues && data.leagues[0] && data.leagues[0].calendar) || []

    return calendar
        .filter(item => typeof item === "object")
        .reduce((all, item) => all.concat(item.entries || [item]), [])
        .map(item => stageName(item.label))
}

function toCupMatch(event, teamId) {
    const competition = (event.competitions && event.competitions[0]) || {}
    const competitors = competition.competitors || []
    const me = competitors.find(side => side.team.id === teamId)
    const opponent = competitors.find(side => side.team.id !== teamId)
    if (!me || !opponent) return null

    const type = (competition.status && competition.status.type) || {}
    const headline = (competition.notes || []).map(note => note.headline || "").join(" ")
    const number = (side, field) => side.score && typeof side.score[field] === "number" ? side.score[field] : null

    return {
        date: event.date,
        dateKnown: event.timeValid !== false,
        stage: stageName(event.seasonType && event.seasonType.name),
        state: type.state,
        postponed: /POSTPONED|CANCELED|ABANDONED/.test(type.name || ""),
        isHome: me.homeAway === "home",
        opponent: opponent.team.shortDisplayName || opponent.team.displayName,
        scored: number(me, "value"),
        conceded: number(opponent, "value"),
        penaltiesFor: number(me, "shootoutScore"),
        penaltiesAgainst: number(opponent, "shootoutScore"),
        twoLegs: Boolean(competition.leg) || /\b(1st|2nd) leg\b/i.test(headline),
        // Only filled in once a tie is over, and not always even then.
        advanced: me.advance === true ? true : opponent.advance === true ? false : null,
        won: me.winner === true,
        lost: opponent.winner === true,
    }
}

// true / false once a tie is settled, null while it is still open.
function tieOutcome(matches) {
    const finished = matches.filter(match => match.state === FINISHED && !match.postponed)
    if (finished.length === 0) return null

    const last = finished[finished.length - 1]
    if (last.advanced !== null) return last.advanced

    if (last.twoLegs) {
        // Winning the first leg settles nothing.
        if (finished.length < 2) return null
        const total = finished.reduce((sum, match) => sum + match.scored - match.conceded, 0)
        if (total !== 0) return total > 0
        if (last.penaltiesFor === null) return null
        return last.penaltiesFor > last.penaltiesAgainst
    }

    if (last.won) return true
    if (last.lost) return false
    return null // a draw with no shootout: replay still to come
}

// Turn a competition's matches into the run through its rounds. `table` is the
// league phase table for European competitions, otherwise null.
function buildRun(name, stages, matches, table = null) {
    const ordered = matches.slice().sort((a, b) => new Date(a.date) - new Date(b.date))
    const matchesIn = stage => ordered.filter(match => match.stage === stage)

    const played = stages.filter(stage => matchesIn(stage).length > 0)
    if (played.length === 0) return null

    const run = { name, table, rounds: [], leaguePhaseOver: false, eliminated: false, champion: false }

    const leaguePhase = stages.find(isLeaguePhase)
    if (leaguePhase) {
        const phaseMatches = matchesIn(leaguePhase)
        run.leaguePhaseOver = played.some(stage => stage !== leaguePhase)
            || (phaseMatches.length > 0 && phaseMatches.every(match => match.state === FINISHED && !match.postponed))
        if (!run.leaguePhaseOver) return run

        if (table && /eliminated/i.test(table.me.zone || "") && played.length === 1) {
            run.eliminated = true
            return run
        }
    }

    // Start the ladder where United entered: PL clubs skip the first rounds.
    const knockouts = stages.filter(stage => stage !== leaguePhase)
    const first = leaguePhase ? 0 : knockouts.indexOf(played[0])
    const lastPlayed = Math.max(...knockouts.map((stage, i) => matchesIn(stage).length > 0 ? i : -1))
    const direct = table && /round of 16/i.test(table.me.zone || "")

    let waiting = true
    for (let i = first; i < knockouts.length; i++) {
        const stage = knockouts[i]
        const legs = matchesIn(stage)

        if (legs.length === 0) {
            const skipped = i < lastPlayed || (i === 0 && leaguePhase && direct)
            run.rounds.push({ stage, status: skipped ? "bye" : waiting ? "draw" : "future", legs })
            if (!skipped) waiting = false
            continue
        }

        const outcome = tieOutcome(legs)
        run.rounds.push({ stage, status: outcome === true ? "won" : outcome === false ? "lost" : "open", legs })

        if (outcome === false) {
            run.eliminated = true
            break
        }
        if (outcome === true && i === knockouts.length - 1) run.champion = true
        if (outcome === null) waiting = false
    }

    return run
}

async function getRun(slug, name, matches) {
    const stages = await getStages(slug)
    // One-off games such as the Community Shield have no rounds to show.
    if (stages.length < 2) return null

    const table = stages.some(isLeaguePhase) ? await getTable(slug) : null
    return buildRun(name, stages, matches, table)
}

// { league, leagueMatchesPlayed, runs }. A cup that fails to load is left out
// rather than taking the league table down with it.
async function getStandings() {
    const [league, past, upcoming] = await Promise.all([getLeagueTable(), fetchEvents(false), fetchEvents(true)])

    const cups = new Map()
    const seen = new Set()
    let leagueMatchesPlayed = 0

    for (const event of past.concat(upcoming)) {
        const slug = event.league && event.league.slug
        if (!slug || seen.has(event.id)) continue
        seen.add(event.id)

        const match = toCupMatch(event, MU_TEAM_ID)
        if (!match) continue

        if (LEAGUES.includes(slug)) {
            if (league && slug === league.slug && match.state === FINISHED && !match.postponed) leagueMatchesPlayed++
        } else if (!/friendly/.test(slug)) {
            if (!cups.has(slug)) cups.set(slug, { name: cleanName(event.league.name), matches: [] })
            cups.get(slug).matches.push(match)
        }
    }

    const runs = await Promise.all([...cups].map(([slug, cup]) =>
        getRun(slug, cup.name, cup.matches).catch(error => {
            console.log(`[rank] Skipped ${slug}: ${error.message}`)
            return null
        })
    ))

    return { league, leagueMatchesPlayed, runs: runs.filter(run => run !== null) }
}

module.exports = { LEAGUES, FINISHED, LIVE, getStandings, toCupMatch, buildRun, stageName }
