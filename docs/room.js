// The connection to a multiplayer room: asks its host for news twice a second and keeps
// the frames in order until the table has shown them. It runs apart from the animation
// clock, so a hidden tab still counts as present.

const PAUSE = 500;
const SEAT = 'barva.seat';

export class RoomLink {
  constructor(api, { code, token, hosted }, { onNews, onGone, onTrouble }, resume = false) {
    Object.assign(this, { api, code, token, onNews, onGone, onTrouble, resume });
    this.since = 0;
    this.frames = [];
    this.open = true;
    this.draining = false;
    this.failing = false;
    remember({ code, token, hosted });
    this.loop();
  }

  send(path, body = {}) {
    return this.api(`room/${path}`, { code: this.code, token: this.token, ...body });
  }

  /** Ask again now instead of waiting out the pause. */
  kick() {
    this.wake?.();
  }

  close() {
    this.open = false;
    this.kick();
  }

  async loop() {
    while (this.open) {
      try {
        const news = await this.send('poll', { since: this.since, resume: this.resume });
        if (!this.open) return;
        this.failing = false;
        // Only the first answer is a snapshot; a later deal should be animated.
        this.resume = false;
        if (news.started) {
          this.since = news.seq;
          this.frames.push(...news.frames);
        }
        this.onNews(news);
      } catch (error) {
        if (!this.open) return;
        if (error.message === 'unknown room' || error.message === 'not in this room') {
          this.open = false;
          forget();
          this.onGone(error);
          return;
        }
        if (!this.failing) this.onTrouble(error);
        this.failing = true;
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, PAUSE);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }
}

// Kept per tab, so a reload returns to the same chair and a second tab is a second player.
function remember(seat) {
  try {
    sessionStorage.setItem(SEAT, JSON.stringify(seat));
  } catch {
    keepInAddress(seat);
  }
}

export function remembered() {
  try {
    return JSON.parse(sessionStorage.getItem(SEAT) ?? 'null');
  } catch {
    // Only a reload gets the chair back: an address copied to a friend opens as an invitation.
    const reloaded = performance.getEntriesByType('navigation')[0]?.type !== 'navigate';
    const kept = new URLSearchParams(location.hash.slice(1));
    if (!reloaded || !kept.has('seat')) return null;
    return { code: kept.get('room'), token: kept.get('seat'), hosted: kept.has('host') };
  }
}

export function forget() {
  try {
    sessionStorage.removeItem(SEAT);
  } catch {
    keepInAddress(null);
  }
}

// A sandboxed page has no storage at all, so the seat rides in the address after '#'.
function keepInAddress(seat) {
  const url = new URL(location.href);
  const kept = new URLSearchParams(url.hash.slice(1));
  kept.delete('seat');
  kept.delete('host');
  if (seat) {
    kept.set('seat', seat.token);
    if (seat.hosted) kept.set('host', '1');
  }
  url.hash = kept.toString();
  history.replaceState(null, '', url);
}
