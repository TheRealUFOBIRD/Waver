// In-game clock. Base speed: 1 game minute per 10 real seconds (day = 4 real hours).
export class GameTime {
  constructor(startHour = 7) {
    this.total = startHour / 24; // in days
    this.speed = 1;
  }
  update(dt) { this.total += (dt * this.speed) / 14400; }
  get day() { return Math.floor(this.total) + 1; }
  get hours() { return (this.total % 1) * 24; }
  setHours(h) { this.total = Math.floor(this.total) + (((h % 24) + 24) % 24) / 24; }
  get label() {
    const h = this.hours, hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
}
