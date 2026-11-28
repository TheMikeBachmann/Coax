// Break-in overrides: force a specific program from a channel's own lineup to
// play on that channel right now, regardless of the schedule. When the program
// ends (or the override is cleared) the channel goes back to its regular
// schedule at the point where the schedule is *now*: the schedule keeps
// running underneath, like a real TV break-in.
//
// Overrides live in memory only. A Coax restart always falls back to the
// regular schedule.

const EventEmitter = require('events');
const channelCache = require('../channel-cache');
const constants = require('../constants');

class OverrideService extends EventEmitter {
    constructor() {
        super();
        this.overrides = {}; // channelNumber -> { program, startedAt, offsetMs, createdAt }
    }

    // Pick a program from the channel's lineup.
    // spec: { ratingKey } or { showTitle, season, episode }
    static findProgram(channel, spec) {
        const programs = (channel.programs || []).filter(p => !p.isOffline && p.type !== 'redirect');
        let matches;
        if (spec.ratingKey) {
            matches = programs.filter(p => `${p.ratingKey}` === `${spec.ratingKey}`);
        } else if (spec.showTitle) {
            const title = `${spec.showTitle}`.toLowerCase();
            matches = programs.filter(p => (p.showTitle || '').toLowerCase() === title);
            if (spec.season !== undefined && spec.season !== null) {
                matches = matches.filter(p => Number(p.season) === Number(spec.season));
            }
            if (spec.episode !== undefined && spec.episode !== null) {
                matches = matches.filter(p => Number(p.episode) === Number(spec.episode));
            }
        } else {
            throw new Error('Specify ratingKey, or showTitle (+ optional season/episode)');
        }
        if (matches.length === 0) {
            return null;
        }
        if (matches.length > 1 && (spec.season === undefined || spec.episode === undefined) && !spec.ratingKey) {
            // showTitle only (or season only): pick one at random
            return matches[Math.floor(Math.random() * matches.length)];
        }
        return matches[0];
    }

    set(channelNumber, program, offsetMs) {
        const now = Date.now();
        offsetMs = Math.max(0, Math.min(offsetMs || 0, program.duration - 60 * 1000));
        this.overrides[channelNumber] = {
            program: JSON.parse(JSON.stringify(program)),
            startedAt: now,
            offsetMs: offsetMs,
            createdAt: new Date(now).toISOString(),
        };
        channelCache.clearPlayback(channelNumber);
        console.log(`Break-in on channel ${channelNumber}: ${program.showTitle || ''} ${program.title} (offset ${Math.round(offsetMs / 1000)}s)`);
        this.emit('override', { channelNumber: channelNumber });
        return this.describe(channelNumber, now);
    }

    clear(channelNumber, reason) {
        if (!this.overrides[channelNumber]) {
            return false;
        }
        delete this.overrides[channelNumber];
        channelCache.clearPlayback(channelNumber);
        console.log(`Break-in on channel ${channelNumber} ended (${reason || 'cleared'}); back to the regular schedule`);
        this.emit('override', { channelNumber: channelNumber });
        return true;
    }

    // Returns { program, timeElapsed } if an override is active for the
    // channel at time t, otherwise null. Expires overrides whose program has
    // (almost) finished.
    getActive(channelNumber, t) {
        const o = this.overrides[channelNumber];
        if (!o) {
            return null;
        }
        const timeElapsed = (t - o.startedAt) + o.offsetMs;
        if (timeElapsed + constants.SLACK >= o.program.duration) {
            delete this.overrides[channelNumber];
            channelCache.clearPlayback(channelNumber);
            console.log(`Break-in on channel ${channelNumber} finished; back to the regular schedule`);
            return null;
        }
        return { program: JSON.parse(JSON.stringify(o.program)), timeElapsed: timeElapsed };
    }

    describe(channelNumber, t) {
        const o = this.overrides[channelNumber];
        if (!o) {
            return null;
        }
        t = t || Date.now();
        const p = o.program;
        const elapsed = (t - o.startedAt) + o.offsetMs;
        return {
            channel: Number(channelNumber),
            showTitle: p.showTitle,
            title: p.title,
            season: p.season,
            episode: p.episode,
            ratingKey: p.ratingKey,
            durationSec: Math.round(p.duration / 1000),
            positionSec: Math.round(elapsed / 1000),
            remainingSec: Math.max(0, Math.round((p.duration - elapsed) / 1000)),
            createdAt: o.createdAt,
        };
    }

    list() {
        const t = Date.now();
        return Object.keys(this.overrides)
            .map(n => {
                // expire finished ones while listing
                if (this.getActive(Number(n), t) === null) return null;
                return this.describe(n, t);
            })
            .filter(x => x !== null);
    }
}

module.exports = new OverrideService();
module.exports.OverrideService = OverrideService;
