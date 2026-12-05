// Weapon stats. Tuned so each gun has a clearly different rhythm.
export const WEAPONS = {
  pistol: {
    id: 'pistol', name: 'M9 SIDEARM', short: 'PISTOL', slot: 1,
    auto: false, damage: 25, rpm: 430, pellets: 1,
    magSize: 15, reserveMax: 150, reloadTime: 1.35,
    range: 140, falloffStart: 45, falloffEnd: 120, falloffMin: 0.55,
    spreadBase: 0.008, spreadMove: 0.030, spreadAim: 0.0018, spreadPerShot: 0.006, spreadMax: 0.055,
    recoilPitch: 2.5, recoilYaw: 0.85, kick: 0.055, shakeAmount: 0.05,
    sound: 'pistol', ammoType: 'pistol',
    price: 0, ammoPrice: 50, ammoPerPack: 45,
    desc: 'Reliable, accurate, always in your pocket.',
  },
  smg: {
    id: 'smg', name: 'VECTOR-9 SMG', short: 'SMG', slot: 2,
    auto: true, damage: 17, rpm: 820, pellets: 1,
    magSize: 30, reserveMax: 300, reloadTime: 1.75,
    range: 110, falloffStart: 26, falloffEnd: 75, falloffMin: 0.42,
    spreadBase: 0.016, spreadMove: 0.034, spreadAim: 0.008, spreadPerShot: 0.0055, spreadMax: 0.075,
    recoilPitch: 1.5, recoilYaw: 0.8, kick: 0.035, shakeAmount: 0.035,
    sound: 'smg', ammoType: 'smg',
    price: 600, ammoPrice: 70, ammoPerPack: 90,
    desc: 'Spits lead. Great up close, wasteful at range.',
  },
  rifle: {
    id: 'rifle', name: 'AK-STORM', short: 'RIFLE', slot: 3,
    auto: true, damage: 30, rpm: 620, pellets: 1,
    magSize: 30, reserveMax: 270, reloadTime: 2.15,
    range: 220, falloffStart: 60, falloffEnd: 160, falloffMin: 0.62,
    spreadBase: 0.011, spreadMove: 0.030, spreadAim: 0.0035, spreadPerShot: 0.0075, spreadMax: 0.085,
    recoilPitch: 3.4, recoilYaw: 1.25, kick: 0.075, shakeAmount: 0.07,
    sound: 'rifle', ammoType: 'rifle',
    price: 1200, ammoPrice: 100, ammoPerPack: 90,
    desc: 'The all-rounder. Hits hard, climbs hard.',
  },
  shotgun: {
    id: 'shotgun', name: 'BREACH-12', short: 'SHOTGUN', slot: 4,
    auto: false, damage: 12, rpm: 78, pellets: 9,
    magSize: 6, reserveMax: 60, reloadTime: 2.6, shellReload: true,
    range: 60, falloffStart: 9, falloffEnd: 32, falloffMin: 0.12,
    spreadBase: 0.055, spreadMove: 0.070, spreadAim: 0.040, spreadPerShot: 0.004, spreadMax: 0.10,
    recoilPitch: 8.5, recoilYaw: 1.8, kick: 0.16, shakeAmount: 0.19,
    sound: 'shotgun', ammoType: 'shotgun',
    price: 800, ammoPrice: 80, ammoPerPack: 24,
    desc: 'Room clearer. Nothing survives a doorway.',
  },
};

export const WEAPON_ORDER = ['pistol', 'smg', 'rifle', 'shotgun'];

/** Damage multiplier by hit zone. */
export const HIT_ZONES = { head: 2.0, torso: 1.0, limb: 0.7 };
