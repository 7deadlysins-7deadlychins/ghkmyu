// Money and the shop catalogue.
import { WEAPONS } from '../weapons/WeaponDefs.js';
import { formatMoney, clamp } from '../core/Utils.js';

export const SHOP_CATALOGUES = {
  gunshop: {
    title: 'AMMU-CITY',
    items: [
      { id: 'ammo_pistol', name: 'Pistol Ammo', desc: '45 rounds, 9mm', price: 50, kind: 'ammo', weapon: 'pistol', amount: 45 },
      { id: 'buy_smg', name: 'Vector-9 SMG', desc: 'Automatic, 30-round magazine', price: 600, kind: 'weapon', weapon: 'smg' },
      { id: 'ammo_smg', name: 'SMG Ammo', desc: '90 rounds', price: 70, kind: 'ammo', weapon: 'smg', amount: 90 },
      { id: 'buy_shotgun', name: 'Breach-12 Shotgun', desc: '9 pellets per shell', price: 800, kind: 'weapon', weapon: 'shotgun' },
      { id: 'ammo_shotgun', name: 'Shotgun Shells', desc: '24 shells', price: 80, kind: 'ammo', weapon: 'shotgun', amount: 24 },
      { id: 'buy_rifle', name: 'AK-Storm Rifle', desc: 'Automatic, hits hard at range', price: 1200, kind: 'weapon', weapon: 'rifle' },
      { id: 'ammo_rifle', name: 'Rifle Ammo', desc: '90 rounds', price: 100, kind: 'ammo', weapon: 'rifle', amount: 90 },
      { id: 'armor', name: 'Body Armor', desc: 'Restores armor to 100', price: 350, kind: 'armor', amount: 100 },
    ],
  },
  store: {
    title: 'QUICKSTOP',
    items: [
      { id: 'snack', name: 'Energy Bar', desc: 'Restores 25 health', price: 40, kind: 'health', amount: 25 },
      { id: 'medkit', name: 'First Aid Kit', desc: 'Restores health to full', price: 150, kind: 'health', amount: 100 },
      { id: 'vest', name: 'Light Vest', desc: 'Adds 50 armor', price: 200, kind: 'armor', amount: 50 },
      { id: 'ammo_pistol', name: 'Pistol Ammo', desc: '30 rounds, under the counter', price: 60, kind: 'ammo', weapon: 'pistol', amount: 30 },
    ],
  },
  gasmart: {
    title: 'FUEL STOP',
    items: [
      { id: 'snack', name: 'Hot Dog', desc: 'Restores 20 health', price: 35, kind: 'health', amount: 20 },
      { id: 'medkit', name: 'First Aid Kit', desc: 'Restores health to full', price: 170, kind: 'health', amount: 100 },
      { id: 'ammo_pistol', name: 'Pistol Ammo', desc: '30 rounds', price: 65, kind: 'ammo', weapon: 'pistol', amount: 30 },
    ],
  },
  safehouse: {
    title: 'SAFE HOUSE',
    items: [
      { id: 'sleep', name: 'Rest', desc: 'Full health and armor, free', price: 0, kind: 'rest' },
      { id: 'save', name: 'Save Game', desc: 'Write progress to this device', price: 0, kind: 'save' },
    ],
  },
  garage: {
    title: 'LOCKUP GARAGE',
    items: [
      { id: 'repair', name: 'Patch Up', desc: 'Restores 50 health', price: 80, kind: 'health', amount: 50 },
      { id: 'vest', name: 'Spare Vest', desc: 'Adds 50 armor', price: 220, kind: 'armor', amount: 50 },
    ],
  },
};

export class Economy {
  constructor(game, starting = 500) {
    this.game = game;
    this.money = starting;
    this.startingMoney = starting;
    this.totalEarned = 0;
  }

  setMoney(v) { this.money = Math.max(0, Math.floor(v)); this.game.ui?.onMoneyChanged(this.money); }

  add(amount, reason = '') {
    this.money = Math.max(0, this.money + Math.floor(amount));
    if (amount > 0) this.totalEarned += amount;
    this.game.ui?.onMoneyChanged(this.money, amount, reason);
    if (amount > 0) this.game.audio.ui('cash');
    return this.money;
  }

  canAfford(price) { return this.money >= price; }

  /** Attempt a purchase. Returns { ok, message }. */
  buy(item) {
    const game = this.game;
    if (!item) return { ok: false, message: 'Nothing to buy' };

    // Some items are refused before money changes hands.
    if (item.kind === 'weapon' && game.weapons.owned[item.weapon]) {
      return { ok: false, message: 'You already own that' };
    }
    if (item.kind === 'ammo' && game.weapons.ammoFull(item.weapon)) {
      return { ok: false, message: 'Ammo already full' };
    }
    if (item.kind === 'ammo' && !game.weapons.owned[item.weapon]) {
      return { ok: false, message: `You don't own a ${WEAPONS[item.weapon].short.toLowerCase()}` };
    }
    if (item.kind === 'health' && game.player.health >= game.player.maxHealth) {
      return { ok: false, message: 'Already at full health' };
    }
    if (item.kind === 'armor' && game.player.armor >= game.player.maxArmor) {
      return { ok: false, message: 'Armor already full' };
    }
    if (item.price > 0 && !this.canAfford(item.price)) {
      game.audio.ui('bad');
      return { ok: false, message: 'Not enough money' };
    }

    switch (item.kind) {
      case 'weapon':
        game.weapons.giveWeapon(item.weapon, true);
        game.weapons.addAmmo(item.weapon, WEAPONS[item.weapon].magSize * 2);
        break;
      case 'ammo':
        game.weapons.addAmmo(item.weapon, item.amount);
        break;
      case 'health':
        game.player.heal(item.amount);
        break;
      case 'armor':
        game.player.addArmor(item.amount);
        break;
      case 'rest':
        game.player.heal(game.player.maxHealth);
        game.player.addArmor(50);
        break;
      case 'save':
        return game.saveGame()
          ? { ok: true, message: 'Progress saved' }
          : { ok: false, message: 'Could not save on this device' };
      default:
        return { ok: false, message: 'Unavailable' };
    }

    if (item.price > 0) this.add(-item.price);
    else game.audio.ui('ok');
    return { ok: true, message: `Bought ${item.name}` };
  }

  formatted() { return formatMoney(this.money); }
}
