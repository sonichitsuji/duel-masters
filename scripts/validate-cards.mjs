#!/usr/bin/env node
// cards.json とデッキの整合性を検証する。
//  - JSONの妥当性 / id・nameの重複 / type・keyword の未知値
//  - triggers[].on / effects[].type の未知値（autoEffect/triggers/activated/chooseTimes/finalRevolution/spellSide を再帰）
//  - ssx に書けるのは能力フィールドのみ / activated の形 / condition の型
//  - decks.js の参照id が存在するか
// 語彙は src の実装に合わせて更新すること（出典はコメント参照）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stepKeysOrdered, orderStepKeys } from "./step-key-order.mjs";
// トリガーに書けるキーの一覧。語彙の出どころは src/cardSchema.js にまとめてある
import { TRIGGER_KEYS } from "../src/cardSchema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

// --- 実装済み語彙（出典: constants.js / engine/steps.js / engine/effects.js / screens/BattleScreen.jsx） ---
const TYPES = new Set(["creature","evo_creature","spell","twinpact","tamaseed","castle","field"]);
const CIVS = new Set(["light","water","darkness","fire","nature","colorless"]);
const KEYWORDS = new Set(["speedAttacker","wBreaker","tBreaker","blocker","cantAttack","sTrigger","drawOnPlay","revolutionChange","invasion","gStrike","charger","zRush","escape","slayer","guardman","unselectable","machFighter","worldBreaker","justDiver","unattackable","cantLeave"]);
const TRIGGER_ONS = new Set(["cast","play","creaturePutBz","castSpell","leave","destroyed","battleDestroy","battleWin","battle","break","attack","block","attackEnd","draw","discard","shieldAdded","shieldLeave","startOfTurn","endOfTurn"]);
const TRIGGER_SCOPES = ["this","self","opponent","both"];
// 旧トリガー名（廃止済み）
const LEGACY_ONS = new Set(["selfCreaturePlay","opponentCreaturePlay","ownCreatureAttack","selfDraw","opponentDiscard",
  "selfCreatureLeave","opponentCreatureLeave","selfBattleDestroy","opponentBattleDestroy",
  "selfCreatureDestroyed","opponentCreatureDestroyed","creatureEnter"]);
const EFFECT_TYPES = new Set([
  // 変数ステップ
  "count","pick","chooseNumber","chooseMode",
  // ターン進行
  "skipRestOfTurn",
  // ドロー/山札
  "drawCards","reveal","search","topToGrave","topToMana","topToShield","topToUnder",
  // 公開カードの行き先
  "revealedToHand","revealedToBz","revealedToMana","revealedToGrave","revealedToDeckTop","revealedToDeckBottom",
  // 手札から
  "handToBz","handToShield","handToGrave","handToDeck","handToHyper","playFromHand",
  // マナから
  "manaToBz","manaToHand","manaToGrave",
  // バトルゾーンから
  "destroy","bzToHand","bzToMana","bzToShield","tap","untap","tapToggle","untapAllMana","powerBuff","grant","battle","ignoreAbilities",
  // 墓地・シールド
  "graveToBz","zonesToBz","graveToHand","graveToDeck","graveToDeckBottom","shieldToHand","shieldToGrave","breakShield",
  // 呪文封じ／攻撃・ブロック封じ
  "denySpell","denyAttackBlock","limitAttackBlock",
  // 山札操作
  "shuffleDeck",
  // 進化元を動かすコスト / 特殊勝利
  "meteorBurn","winGame",
  // 召喚元ゾーンの拡張
  "grantSummonFrom",
  // 覚醒／解除（サイキック・クリーチャーを裏返す）
  "awaken","unawaken","usePlayTrigger",
  // 遅延
  "scheduleReviveSubjectEndOfTurn",
]);
// 旧記法（廃止済み）。見つかったらエラーにする
const LEGACY_TYPES = new Set(["draw","destroyUnder","handDestroy","sendToMana","bounce","manaReturn","deckSearch","tapAll","deckToMana",
  "revealDeckTop","chooseFromRevealed","restRevealedToBottom","millTop","millTopToMana","millTopToManaIfDragon","searchSpellToTop",
  "drawPerFilter","drawCardsPerTappedOpponent","discardHandDrawPlusOne","playFromRevealed","putFilteredFromHand","playLightCreatureFromHand",
  "castFilteredSpellFromHand","castFreeSTriggerSpellFromHand","putFromHandFreeUnderHandCount","reviveFilteredFromGrave","reviveSelfFromGrave",
  "reviveFromDestroyedOwnerGrave","optionalReviveFromMilled","bounceSelectCreature","bounceElement","bounceMaxCost","bzSelectToMana",
  "manaCreatureSelectToBZ","destroyChooseAny","destroyNonColor","tapAllOpponent","tapSelectCreature","tapNoUntapNextTurn",
  "tapOrUntapSelectCreature","untapSelectCreature","battleOpponentCreature","breakOpponentShieldChoice","debuffOpponentPower",
  "grantTempBuffToSelf","setUntapAfterAttack","grantSAUntapAfterAttack","shieldizeTopDeck","shieldizeFromHand","shieldizeOpponentCreature",
  "returnShieldToHand","selectShieldToGrave","handDiscard","randomDiscardOpponent"]);

// 能力フィールド（カード直下にも ssx 内にも書ける）。ssx はこの集合だけを許可する。
const ABILITY_KEYS = new Set([
  "keywords","triggers","activated","summonFrom","freeCast","replaceLose","replaceLeave","replaceEnter","replaceShieldAdd","recycle","costReduce","condPower","grantKeywords","grantRace","grantPowerBoost",
  "grantPowerBoostGrave","selfPowerBoostGrave","powerAttacker","poweredBreaker",
  "hyperKeywords","hyperPower","grantShieldSTrigger",
]);
// 覚醒後の面に書けるキー。カード直下と同じ語彙のうち、面として入れ替わるものだけ
const AWAKEN_SIDE_KEYS = new Set([...ABILITY_KEYS, "name","cost","power","race","civ","effect"]);
const SUMMON_ZONES = new Set(["grave","mana"]);
const COST_REDUCE_ZONES = new Set(["bz","shield","mana","grave","hand"]);
// 「〜1枚につき」の数え上げ対象ゾーン（countCardsInZone / count ステップ）
const COUNT_ZONES = new Set(["bz","shield","mana","grave","hand","deck"]);
// costReduce.amountPer 専用。「今回の召喚で重ねる進化元の枚数」を数える
const AMOUNT_PER_ZONES = new Set([...COUNT_ZONES, "evolutionBase"]);
// on:"attack" の attackTarget（攻撃先）。シールドブレイクもダイレクトアタックも "player"
const ATTACK_TARGETS = new Set(["creature","player"]);
const EVOLUTION_ZONES = new Set(["bz","grave","mana"]);
const EVOLUTION_KEYS = new Set(["zone","count","min","neo","filter"]);
// zonesToBz が候補を集められるゾーン
const ZONES_TO_BZ_FROM = new Set(["grave","mana","hand","hyper"]);
// 専用の型が無いゾーン（1つだけでも zonesToBz で書いてよい）
const ZONES_TO_BZ_SOLO_OK = new Set(["hyper"]);
const METEOR_BURN_TO = new Set(["grave","mana","hand","shield","deck"]);
// count(数値)を要する condition。
const CONDITION_TYPES = new Set(["civicCount","stackCount"]);
// min/max で枚数の範囲を書く condition（count は取らない）。
const RANGE_CONDITION_TYPES = new Set(["shieldCount","shieldsBroken"]);
// 引数を取らない condition。
const COUNTLESS_CONDITION_TYPES = new Set(["oniEnd"]);
// 引数を取らず、そのカード自身だけを見る condition（相手の盤面を見ないのでどこにでも書ける）
const SELF_ONLY_CONDITION_TYPES = new Set(["isEvolution"]);
// 自分のゾーンだけを見る condition。manaHas は filters（それぞれ1枚以上必要な条件）を取る
const MANA_HAS_TYPE = "manaHas";
// 相手の盤面を見る condition は triggers / activated でしか書けない
// （継続能力の評価経路は otherState を受け取らないため）。
const CONDITION_WHO = ["self","opponent","any"];
const ACTIVATED_TIMINGS = new Set(["ownTurn","any"]);
const LOSE_CAUSES = new Set(["deckOut"]);
// replaceLeave の to。"effect" は「ゾーンへ動かすかわりに、書かれた効果を行う」
const LEAVE_TO = new Set(["mana","hand","shield","deck","effect"]);
// replaceLeave の from:「破壊される時だけ」に限定する時に書く（省略なら離れ方を問わない）
const LEAVE_FROM = new Set(["destroy"]);
// replaceEnter:「出る時、かわりに〜」の行き先
const ENTER_TO = new Set(["hyper","mana","grave","hand"]);
// replaceShieldAdd:「シールドゾーンに置く時、かわりに〜」の行き先
const SHIELD_ADD_TO = new Set(["grave","hand","mana","deck"]);
// costOver（「あるゾーンの枚数よりコストが大きい」）で数えられるゾーン
const COST_OVER_OF = ["owner","source"];
const ENTER_RELEASE = new Set(["startOfOwnerTurn"]);
const ENTER_WHO = ["self","opponent","both"];
// playFromHand で唱えられる（＝出せる）元のゾーン
// on:"castSpell" の fromZone（どこから唱えた呪文か）
const CAST_FROM_ZONES = new Set(["hand","grave"]);
// playFromHand の zone。eventCards は「その誘発の元になった出来事のカード」（捨てたその呪文 等）、
// revealed は reveal で公開したカード（そのまま実行する）
const PLAY_FROM_ZONES = new Set(["hand","grave","eventCards","revealed"]);
// zone:"bzCards"（バトルゾーンのカードを1枚ずつ）を書ける効果
const BZ_CARDS_TYPES = new Set(["destroy","bzToHand","bzToMana","bzToShield"]);
// search の行き先。"under" は pick で選んだカードの下
const SEARCH_DESTINATIONS = new Set(["hand","deckTop","bz","mana","under"]);
// graveToHand の zone。既定の墓地のほか、"wasUnder"（そのクリーチャーの下にあったカード）を指せる
const GRAVE_TO_HAND_ZONES = new Set(["grave","wasUnder"]);
// spellAfterCast: 唱えた後、墓地のかわりに置く場所と、その対象になる「唱えたゾーン」
const SPELL_AFTER_CAST_TO = new Set(["deckBottom","deckTop","hand","mana","shield"]);
const SPELL_AFTER_CAST_FROM = new Set(["hand","grave","any"]);
// denySpell の期限
const DENY_SPELL_UNTIL = new Set(["endOfNextTurn"]);
// staticDeny の種類
const STATIC_DENY_TYPES = new Set(["cantPutCreature","cantPutCreatureFromNonHand","cantCastSpell"]);

// 効果ステップに書けるキー。綴り違い（takeall / oneplayer など）を弾くために使う。
// 出典: src/engine/effects.js の effect.X 参照。新しいキーを実装したらここにも足すこと。
const EFFECT_KEYS = new Set([
  "type","label","target","zone","zones","filter","amount","count","maxSelect","min","max",
  "all","any","takeAll","random","order","as","optional","ifPrevious","onlyIf","subject","selfFrom","onePlayer",
  "asCost","under","canUseTrigger","choosePlayer","side","until","templates","afterCast","mode",
  "self","owner","destination","to","tapped","free","reason","timing","maxPerTurn",
  "perUnit","expires","keywords","tempKeyword","tempKeywords","summoningSickness",
  "destroyAtEndOfTurn","noUntapNextTurn","untapAfterAttack","untap",
]);
// filter に書けるキー（engine/effects.js の matchFilter ＋ gameLogic.js の matchCardFilter）
const FILTER_KEYS = new Set([
  "side","civ","civNot","raceContains","nameContains","notNameSelf","keyword","multiColor",
  "element","elementOnly","creatureOnly","notSelf","tapped","hasCip","type","self","psychic","evolution",
  "cost","maxCost","minCost","maxPower","minPower","maxCostSelf","neo","not","uid",
]);
// costOver:「あるゾーンのカードの枚数よりコストが大きい」（キャディ・ビートル）
function checkCostOver(spec, where) {
  if (spec == null) return;
  if (typeof spec !== "object" || Array.isArray(spec)) { errors.push(`${where}.costOver: オブジェクトで書いてください`); return; }
  for (const k of Object.keys(spec)) {
    if (!["zone","filter","of"].includes(k)) errors.push(`${where}.costOver: 未知のキー "${k}"（綴り違い？）`);
  }
  if (!COUNT_ZONES.has(spec.zone)) errors.push(`${where}.costOver: zone は ${[...COUNT_ZONES].join("/")}`);
  if (spec.of != null && !COST_OVER_OF.includes(spec.of)) errors.push(`${where}.costOver: of は ${COST_OVER_OF.join("/")}`);
  checkFilterKeys(spec.filter, `${where}.costOver`);
}
function checkFilterKeys(filter, where) {
  if (!filter || typeof filter !== "object") return;
  for (const k of Object.keys(filter)) {
    if (!FILTER_KEYS.has(k)) errors.push(`${where}.filter: 未知のキー "${k}"（綴り違い？）`);
  }
  // not:「〜ではない」の中身も filter と同じ語彙なので、同じ検査を再帰でかける
  if (filter.not != null) {
    const subs = Array.isArray(filter.not) ? filter.not : [filter.not];
    for (const sub of subs) {
      if (!sub || typeof sub !== "object" || Array.isArray(sub)) {
        errors.push(`${where}.filter.not: filter オブジェクト（またはその配列）を書いてください`);
        continue;
      }
      checkFilterKeys(sub, `${where}.filter.not`);
    }
  }
}

const errors = [];
const warnings = [];

const cardsPath = path.join(root, "public", "cards.json");
let cards;
try { cards = JSON.parse(fs.readFileSync(cardsPath, "utf8")); }
catch (e) { console.error("❌ cards.json のJSONが不正:", e.message); process.exit(1); }

// steps/effect の再帰検証
// chooseTimes（○回選ぶ）/ chooseMode（いずれか1つを選ぶ）の選択肢を検査する
function checkTemplates(eff, where) {
  if (!Array.isArray(eff.templates) || eff.templates.length < 2) {
    errors.push(`${where}: ${eff.type} には templates が2つ以上必要です`);
  }
  for (const t of eff.templates || []) {
    if (t.steps) { errors.push(`${where}: templates 内が旧記法 steps`); continue; }
    if (!t.label) errors.push(`${where}: templates の各要素に label が必要です`);
    for (const k of Object.keys(t)) {
      if (!["label", "effects"].includes(k)) errors.push(`${where}: templates の未知のキー "${k}"（綴り違い？）`);
    }
    if (!Array.isArray(t.effects) || t.effects.length === 0) errors.push(`${where}: templates の "${t.label || "?"}" に effects がありません`);
    for (const e of t.effects || []) checkOne(e, `${where} > ${t.label || "?"}`);
  }
}
function checkOne(e, where) {
  if (!e || !e.type) { errors.push(`${where}: type の無い効果要素`); return; }
  for (const k of Object.keys(e)) {
    if (!EFFECT_KEYS.has(k)) errors.push(`${where}: 効果ステップの未知のキー "${k}"（綴り違い？）`);
  }
  // キーの並びは scripts/step-key-order.mjs で決めてある。
  // add-card.mjs は自動でそろえるので、ここに引っかかるのは手で書き足した時だけ
  if (!stepKeysOrdered(e)) {
    warnings.push(`${where}: 効果ステップのキーの並びが規約と違います（${Object.keys(e).join(" → ")}）`
      + `\n    正しい並び: ${Object.keys(orderStepKeys(e)).join(" → ")}`);
  }
  checkFilterKeys(e.filter, where);
  // chooseMode は effects の途中に置けるので、ここでも選択肢を見る
  if (e.type === "chooseMode") checkTemplates(e, where);
  if (LEGACY_TYPES.has(e.type)) errors.push(`${where}: 旧記法の効果 "${e.type}"（新語彙へ移行してください）`);
  else if (!EFFECT_TYPES.has(e.type)) errors.push(`${where}: 未知の効果type "${e.type}"`);
  // eventPlayer:「そのプレイヤー」＝この誘発を起こした側（target:"both" の誘発と組で使う）
  if (e.target && !["self","opponent","both","eventPlayer"].includes(e.target)) errors.push(`${where}: 未知のtarget "${e.target}"`);
  if (e.type === "grantSummonFrom" && !SUMMON_ZONES.has(e.zone)) errors.push(`${where}: grantSummonFrom の zone は ${[...SUMMON_ZONES].join("/")}`);
  if (e.order && !["shuffle", "choose"].includes(e.order)) errors.push(`${where}: order は "shuffle" か "choose"`);
  if (e.onlyIf != null) {
    if (typeof e.onlyIf !== "object" || Array.isArray(e.onlyIf)) errors.push(`${where}: onlyIf はオブジェクト`);
    else {
      for (const k of Object.keys(e.onlyIf)) if (!["count","min","max"].includes(k)) errors.push(`${where}.onlyIf: 未知のキー "${k}"`);
      if (e.onlyIf.count == null) errors.push(`${where}.onlyIf: count（変数名）が必要です`);
      if (e.onlyIf.min == null && e.onlyIf.max == null) errors.push(`${where}.onlyIf: min か max が必要です`);
    }
  }
  // asCost:「破壊した／捨てたカードと同じコスト」を変数に控える
  if (e.asCost != null && !["destroy", "handToGrave"].includes(e.type)) {
    errors.push(`${where}: asCost は type:"destroy" / "handToGrave" でのみ使えます`);
  }
  // 「〜できない」系の期限付き制限（→ gameLogic の restrictions）
  if (e.mode != null && e.type !== "denyAttackBlock") errors.push(`${where}: mode は type:"denyAttackBlock" でのみ使えます`);
  if (e.mode != null && !["both","attack","block"].includes(e.mode)) errors.push(`${where}: mode は both/attack/block`);
  if (e.type === "limitAttackBlock" && e.maxPerTurn != null && typeof e.maxPerTurn !== "number") {
    errors.push(`${where}: limitAttackBlock の maxPerTurn は数値`);
  }
  // filter.uid は engine が選択の結果を焼き込むためのもの。データに直接書くものではない
  if (e.filter?.uid != null) errors.push(`${where}.filter: uid はデータに書けません（選択の結果を engine が焼き込むためのキー）`);
  // afterCast:「そうしたら、唱えた後、墓地に置くかわりに〜」。この1回の cast にだけ乗る置換
  if (e.afterCast != null) {
    if (e.type !== "playFromHand") errors.push(`${where}: afterCast は type:"playFromHand" でのみ使えます`);
    if (typeof e.afterCast !== "object" || Array.isArray(e.afterCast)) errors.push(`${where}.afterCast: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(e.afterCast)) {
        if (k !== "to") errors.push(`${where}.afterCast: 未知のキー "${k}"（綴り違い？）`);
      }
      if (!SPELL_AFTER_CAST_TO.has(e.afterCast.to)) errors.push(`${where}.afterCast: to は ${[...SPELL_AFTER_CAST_TO].join("/")}`);
    }
  }
  if (e.choosePlayer != null) {
    if (typeof e.choosePlayer !== "boolean") errors.push(`${where}: choosePlayer は真偽値`);
    else if (e.choosePlayer) {
      if (e.target !== "both") errors.push(`${where}: choosePlayer は target:"both" と一緒に使います（どちらのプレイヤーも選べるため）`);
      if (e.onePlayer) errors.push(`${where}: choosePlayer と onePlayer は併用できません（前者はプレイヤーを、後者はカードを選ばせる）`);
    }
  }
  if (e.canUseTrigger != null) {
    if (e.type !== "shieldToHand") errors.push(`${where}: canUseTrigger は type:"shieldToHand" でのみ使えます（他のゾーンへ動かす時はS・トリガーを使えません）`);
    else if (typeof e.canUseTrigger !== "boolean") errors.push(`${where}: canUseTrigger は真偽値`);
  }
  if (e.selfFrom != null) {
    if (e.type !== "battle") errors.push(`${where}: selfFrom は type:"battle" でのみ使えます`);
    else if (e.selfFrom !== "lastPut") errors.push(`${where}: selfFrom は "lastPut" のみ`);
  }
  if (e.side != null) {
    if (e.type !== "playFromHand") errors.push(`${where}: side は type:"playFromHand" でのみ使えます（ツインパクトのどちらの面で唱えるか）`);
    else if (!["creature","spell"].includes(e.side)) errors.push(`${where}: side は "creature" か "spell"`);
  }
  if (e.type === "graveToHand" && e.zone != null && !GRAVE_TO_HAND_ZONES.has(e.zone)) {
    errors.push(`${where}: graveToHand の zone は ${[...GRAVE_TO_HAND_ZONES].join("/")}`);
  }
  // 下にあったカードは「破壊された時」のように、離れた後の誘発でしか見られない
  if (e.zone === "wasUnder" && e.type !== "graveToHand") {
    errors.push(`${where}: zone:"wasUnder" が使えるのは graveToHand だけです`);
  }
  // 「カード単位で選ぶ」。進化クリーチャーの重なりを1枚ずつ候補にする
  if (e.zone === "bzCards" && !BZ_CARDS_TYPES.has(e.type)) {
    errors.push(`${where}: zone:"bzCards" が使えるのは ${[...BZ_CARDS_TYPES].join("/")} だけです`);
  }
  // search の行き先。destination:"under" は「pick で選んだカードの下」に置く
  if (e.type === "search" && e.destination != null && !SEARCH_DESTINATIONS.has(e.destination)) {
    errors.push(`${where}: search の destination は ${[...SEARCH_DESTINATIONS].join("/")}`);
  }
  if (e.under != null && e.type !== "search" && e.type !== "topToUnder") {
    errors.push(`${where}: under が使えるのは search / topToUnder だけです`);
  }
  if (e.type === "search" && e.destination === "under" && e.under == null) {
    errors.push(`${where}: search destination:"under" は under（pick で選んだカードの変数名）が必要です`);
  }

  if (e.type === "playFromHand" && e.zone === "revealed" && e.target != null && e.target !== "self") {
    errors.push(`${where}: playFromHand の zone:"revealed" に target は書けません（公開カードは`
      + `プレイヤーごとに分かれていないので、"self" 以外だと同じカードを2回実行してしまう）`);
  }
  if (e.type === "playFromHand" && e.zone != null && !PLAY_FROM_ZONES.has(e.zone)) {
    errors.push(`${where}: playFromHand の zone は ${[...PLAY_FROM_ZONES].join("/")}`);
  }
  if (e.until != null && e.type !== "denySpell") errors.push(`${where}: until は type:"denySpell" でのみ使えます`);
  if (e.type === "denySpell" && e.until != null && !DENY_SPELL_UNTIL.has(e.until)) {
    errors.push(`${where}: denySpell の until は ${[...DENY_SPELL_UNTIL].join("/")}`);
  }
  if (e.type === "meteorBurn") {
    if (e.to && !METEOR_BURN_TO.has(e.to)) errors.push(`${where}: meteorBurn の to は ${[...METEOR_BURN_TO].join("/")}`);
    if (e.count != null && typeof e.count !== "number") errors.push(`${where}: meteorBurn の count は数値`);
  }
  // 「数字を1つ選ぶ」。選んだ数は as で変数に入れて、以降のステップから {var} で参照する
  if ((e.min != null || e.max != null) && e.type !== "chooseNumber") {
    errors.push(`${where}: min/max は type:"chooseNumber" でのみ使えます`);
  }
  if (e.type === "chooseNumber") {
    if (!e.as) errors.push(`${where}: chooseNumber は as（選んだ数を入れる変数名）が必要`);
    for (const k of ["min", "max"]) if (e[k] != null && typeof e[k] !== "number") errors.push(`${where}: chooseNumber の ${k} は数値`);
    if (e.min != null && e.max != null && e.min > e.max) errors.push(`${where}: chooseNumber の min が max より大きい`);
  }
  // 「自分の墓地またはマナゾーンから出す」。1ゾーンだけなら graveToBz / manaToBz で書く
  if (e.zones != null && e.type !== "zonesToBz") errors.push(`${where}: zones は type:"zonesToBz" でのみ使えます`);
  if (e.type === "zonesToBz") {
    // 1ゾーンだけなら専用の型（graveToBz / manaToBz / handToBz）を使う。
    // ただし専用の型が無いゾーン（超次元ゾーン）は1つでも zonesToBz で書く
    const soloOk = Array.isArray(e.zones) && e.zones.length === 1 && ZONES_TO_BZ_SOLO_OK.has(e.zones[0]);
    if (!Array.isArray(e.zones) || (e.zones.length < 2 && !soloOk)) errors.push(`${where}: zonesToBz の zones は2つ以上のゾーンの配列（1つなら graveToBz / manaToBz を使ってください。${[...ZONES_TO_BZ_SOLO_OK].join("/")} は1つでも可）`);
    else for (const z of e.zones) if (!ZONES_TO_BZ_FROM.has(z)) errors.push(`${where}: zonesToBz の zones は ${[...ZONES_TO_BZ_FROM].join("/")}`);
  }
}

// 召喚元ゾーンの拡張（墓地・マナからの召喚許可）
// バトルゾーン＋表向きシールドのカードが配る「許可」の検査。
// summonFrom（墓地・マナから召喚してよい）と freeCast（コストを支払わずに実行してよい）は
// zone を取るかどうかしか違わないので1本にする（実装側の collectPermissions と対になる）。
function checkPermissions(list, where, field, { needsZone = false } = {}) {
  if (!Array.isArray(list)) { errors.push(`${where}.${field}: 配列である必要があります`); return; }
  // label はコードが読まない説明用（既存カードが書いている）
  const keys = ["label", "timing", "maxPerTurn", "filter", "condition", ...(needsZone ? ["zone"] : [])];
  list.forEach((p, i) => {
    const w = `${where}.${field}[${i}]`;
    if (!p || typeof p !== "object") { errors.push(`${w}: オブジェクトである必要があります`); return; }
    for (const k of Object.keys(p)) if (!keys.includes(k)) errors.push(`${w}: 未知のキー "${k}"（綴り違い？）`);
    if (needsZone && !SUMMON_ZONES.has(p.zone)) errors.push(`${w}: zone は ${[...SUMMON_ZONES].join("/")} のいずれか`);
    if (p.timing && !ACTIVATED_TIMINGS.has(p.timing)) errors.push(`${w}: 未知の timing "${p.timing}"`);
    if (p.maxPerTurn != null && typeof p.maxPerTurn !== "number") errors.push(`${w}: maxPerTurn は数値`);
    checkFilterKeys(p.filter, w);
    // 継続能力なので相手の盤面は見られない（allowBothSides は既定の false）
    checkCondition(p.condition, w);
  });
}
function checkEffect(eff, where) {
  if (!eff || typeof eff !== "object") return;
  if (eff.type === "steps" || eff.steps) { errors.push(`${where}: 旧記法 type:"steps"/steps は廃止（effects へ）`); return; }
  if (eff.type === "chooseTimes" || eff.type === "chooseMode") { checkTemplates(eff, where); return; }
  if (eff.effects) {
    eff.effects.forEach((e, i) => {
      checkOne(e, where);
      // meteorBurn は支払えないと以降が打ち切られるので、先頭以外に置くのは意図しにくい
      if (e?.type === "meteorBurn" && i !== 0) warnings.push(`${where}: meteorBurn は effects の先頭に置いてください（以降のステップが打ち切られます）`);
      // 「そうしたら」は直前のステップに依存するので、先頭には置けない
      if (e?.ifPrevious && i === 0) errors.push(`${where}: 先頭のステップに ifPrevious は指定できません（直前のステップがありません）`);
      if (e?.ifPrevious != null && typeof e.ifPrevious !== "boolean") errors.push(`${where}: ifPrevious は真偽値`);
      // under:"<変数名>" は、同じ effects 列の前のステップの pick が as で控えた名前を指す
      if (e?.under && !eff.effects.slice(0, i).some(p => p.type === "pick" && p.as === e.under)) {
        errors.push(`${where}: under:"${e.under}" を控えている pick が手前のステップにありません`);
      }
    });
    return;
  }
  if (eff.type) errors.push(`${where}: 単純効果 "${eff.type}" は廃止（effects 配列へ）`);
}

// allowBothSides: 相手の盤面も見られる文脈か（triggers / activated）。
// who が "opponent"/"any" の条件は継続能力（condPower / grantKeywords）には書けない。
// allowEvolutionBase: cardCount の zone:"evolutionBase"（今回の召喚で重ねる進化元の枚数）を
// 書ける文脈か。この値はプレイ時にしか決まらず、costReduce の評価にだけ渡している。
function checkCondition(cond, where, allowBothSides = false, allowEvolutionBase = false) {
  if (!cond || typeof cond !== "object") return;
  if (cond.flag) return; // 任意のプレイヤー状態フラグ
  if (!cond.type) { errors.push(`${where}: condition に type も flag もありません`); return; }
  // そのカード自身を見るだけの condition は、継続能力（staticDeny など）にも書ける
  if (SELF_ONLY_CONDITION_TYPES.has(cond.type)) {
    for (const k of Object.keys(cond)) {
      if (!["type", "value"].includes(k)) errors.push(`${where}: condition "${cond.type}" の未知のキー "${k}"`);
    }
    if (cond.value != null && typeof cond.value !== "boolean") errors.push(`${where}: condition の value は真偽値`);
    return;
  }
  // manaHas:「自分のマナゾーンに光・水・自然の各文明があれば」（鬼エンドと同じ読み方）
  if (cond.type === MANA_HAS_TYPE) {
    for (const k of Object.keys(cond)) {
      if (!["type", "filters"].includes(k)) errors.push(`${where}: condition "manaHas" の未知のキー "${k}"`);
    }
    if (!Array.isArray(cond.filters) || !cond.filters.length) {
      errors.push(`${where}: condition "manaHas" に filters（配列）が必要です`);
    } else cond.filters.forEach((f2, i) => checkFilterKeys(f2, `${where}.condition.filters[${i}]`));
    return;
  }
  // graveCountAtLeast:「自分の墓地にカードがN枚以上あれば」
  if (cond.type === "graveCountAtLeast") {
    for (const k of Object.keys(cond)) {
      if (!["type", "amount"].includes(k)) errors.push(`${where}: condition "graveCountAtLeast" の未知のキー "${k}"`);
    }
    if (typeof cond.amount !== "number") errors.push(`${where}: condition "graveCountAtLeast" に amount(数値) が必要です`);
    return;
  }
  const needsOpponent = cond.who === "opponent" || cond.who === "any" || COUNTLESS_CONDITION_TYPES.has(cond.type);
  if (needsOpponent && !allowBothSides) {
    errors.push(`${where}: 相手の盤面を見る condition は triggers / activated でのみ使えます`);
  }
  if (COUNTLESS_CONDITION_TYPES.has(cond.type)) return;
  // cardCount:「あるゾーンの、ある条件のカードが N 枚以上／以下」。zone と min/max を取る
  if (cond.type === "cardCount") {
    if (cond.who != null && !CONDITION_WHO.includes(cond.who)) errors.push(`${where}: condition の who は ${CONDITION_WHO.join("/")}`);
    if (cond.zone === "evolutionBase") {
      // 「NEO進化クリーチャーとして召喚するなら」。盤面のゾーンではなく今回重ねる枚数を見るので、
      // プレイ時の文脈を受け取る costReduce の中でしか意味を持たない（他では常に 0 になる）
      if (!allowEvolutionBase) errors.push(`${where}: condition "cardCount" の zone:"evolutionBase" は costReduce.condition でのみ使えます`);
      if (cond.who != null) errors.push(`${where}: condition "cardCount" の zone:"evolutionBase" に who は書けません（盤面を見ないので無意味です）`);
    } else if (!COUNT_ZONES.has(cond.zone)) errors.push(`${where}: condition "cardCount" の zone が不正です（${[...COUNT_ZONES].join("/")}/evolutionBase）`);
    if (cond.min == null && cond.max == null) errors.push(`${where}: condition "cardCount" に min か max が必要です`);
    for (const k of ["min","max"]) if (cond[k] != null && typeof cond[k] !== "number") errors.push(`${where}: condition の ${k} は数値`);
    checkFilterKeys(cond.filter, `${where}.condition(cardCount)`);
    for (const k of Object.keys(cond)) {
      if (!["type","zone","filter","min","max","who"].includes(k)) errors.push(`${where}: condition "cardCount" の未知のキー "${k}"`);
    }
    return;
  }
  if (RANGE_CONDITION_TYPES.has(cond.type)) {
    if (cond.who != null && !CONDITION_WHO.includes(cond.who)) errors.push(`${where}: condition の who は ${CONDITION_WHO.join("/")}`);
    if (cond.min == null && cond.max == null) errors.push(`${where}: condition "${cond.type}" に min か max が必要です`);
    for (const k of ["min","max"]) if (cond[k] != null && typeof cond[k] !== "number") errors.push(`${where}: condition の ${k} は数値`);
    return;
  }
  if (!CONDITION_TYPES.has(cond.type)) errors.push(`${where}: 未知の condition.type "${cond.type}"`);
  else if (typeof cond.count !== "number") errors.push(`${where}: condition "${cond.type}" に count(数値) が必要です`);
}

function checkTrigger(tr, where) {
  // 綴り違い（turnOf を turnof と書く等）は、今まで黙って無視されていた
  for (const k of Object.keys(tr)) {
    if (!TRIGGER_KEYS.has(k)) errors.push(`${where}(${tr.on}): 未知のキー "${k}"`);
  }
  if (LEGACY_ONS.has(tr.on)) errors.push(`${where}: 旧トリガー名 "${tr.on}"（on＋target 形式へ移行してください）`);
  else if (!TRIGGER_ONS.has(tr.on)) errors.push(`${where}: 未知のtrigger on "${tr.on}"`);
  if (tr.target && !TRIGGER_SCOPES.includes(tr.target)) errors.push(`${where}(${tr.on}): 未知のtarget "${tr.target}"`);
  // method（どうやって出したか）と paid（コストを支払ったか）は独立した2つの軸。
  // どちらも書かなければ絞らない（「S・トリガー＝summon かつ paid:false」のように組み合わさる）
  if (tr.method && !["summon","cast","put"].includes(tr.method)) errors.push(`${where}(${tr.on}): 未知のmethod "${tr.method}"`);
  if (tr.method === "cast" && tr.on !== "castSpell") errors.push(`${where}(${tr.on}): method:"cast" は on:"castSpell" でのみ使えます`);
  if (["summon","put"].includes(tr.method) && tr.on !== "creaturePutBz") errors.push(`${where}(${tr.on}): method:"${tr.method}" は on:"creaturePutBz" でのみ使えます`);
  // paid（コストを支払ったか）と manaTapped（マナゾーンのカードを実際にタップしたか）も別物。
  // コスト0のカードを普通にプレイすると paid:true / manaTapped:false になる
  for (const k of ["paid", "manaTapped"]) {
    if (tr[k] == null) continue;
    if (typeof tr[k] !== "boolean") errors.push(`${where}(${tr.on}): ${k} は真偽値`);
    if (!["creaturePutBz","castSpell","play"].includes(tr.on)) errors.push(`${where}(${tr.on}): ${k} は on:"creaturePutBz" / "castSpell" / "play" でのみ使えます`);
  }
  if (tr.effect) errors.push(`${where}(${tr.on}): 旧記法 effect（effects へ）`);
  if (tr.oncePerTurn != null && typeof tr.oncePerTurn !== "boolean") errors.push(`${where}(${tr.on}): oncePerTurn は真偽値`);
  if (tr.lastCard != null) {
    if (typeof tr.lastCard !== "boolean") errors.push(`${where}(${tr.on}): lastCard は真偽値`);
    if (tr.on !== "draw") errors.push(`${where}(${tr.on}): lastCard は on:"draw" でのみ使えます`);
  }
  if (tr.oncePerGame != null && typeof tr.oncePerGame !== "boolean") errors.push(`${where}(${tr.on}): oncePerGame は真偽値`);
  if (tr.firstEachTurn != null) {
    if (typeof tr.firstEachTurn !== "boolean") errors.push(`${where}(${tr.on}): firstEachTurn は真偽値`);
    if (tr.on !== "attack") errors.push(`${where}(${tr.on}): firstEachTurn は on:"attack" でのみ使えます`);
  }
  // attackTarget: 攻撃先がプレイヤーかクリーチャーか。「クリーチャーが自分を攻撃する時」は
  // target:"opponent" ＋ attackTarget:"player"（シールドブレイクもダイレクトアタックも "player"）
  if (tr.attackTarget != null) {
    if (tr.on !== "attack") errors.push(`${where}(${tr.on}): attackTarget は on:"attack" でのみ使えます`);
    if (!ATTACK_TARGETS.has(tr.attackTarget)) errors.push(`${where}(${tr.on}): attackTarget は ${[...ATTACK_TARGETS].join("/")}`);
  }
  if (tr.fromZone != null) {
    if (tr.on !== "castSpell") errors.push(`${where}(${tr.on}): fromZone は on:"castSpell" でのみ使えます`);
    else if (!CAST_FROM_ZONES.has(tr.fromZone)) errors.push(`${where}(${tr.on}): fromZone は ${[...CAST_FROM_ZONES].join("/")}`);
  }
  // on:"cast" は「この呪文を唱えた時の効果」＝呪文の本体。誘発型能力ではないので
  // target や condition で絞るものではない（唱えたら必ず起きる）
  if (tr.on === "cast") {
    if (tr.target) errors.push(`${where}(cast): on:"cast" は呪文の本体なので target は書けません`);
    if (tr.oncePerTurn || tr.oncePerGame) errors.push(`${where}(cast): on:"cast" に oncePerTurn / oncePerGame は書けません`);
  }
  checkCondition(tr.condition, `${where}(${tr.on})`, true);
  checkEffect(tr, `${where}(${tr.on})`);
}

// 起動型能力（プレイヤーが任意のタイミングで使う能力）
function checkActivated(list, where) {
  if (!Array.isArray(list)) { errors.push(`${where}.activated: 配列である必要があります`); return; }
  list.forEach((ab, i) => {
    const w = `${where}.activated[${i}]`;
    if (!ab || typeof ab !== "object") { errors.push(`${w}: オブジェクトである必要があります`); return; }
    if (!Array.isArray(ab.effects) || ab.effects.length === 0) errors.push(`${w}: effects(非空配列) が必要です`);
    else for (const e of ab.effects) checkOne(e, w);
    if (ab.steps) errors.push(`${w}: 旧記法 steps は廃止（effects へ）`);
    if (ab.timing && !ACTIVATED_TIMINGS.has(ab.timing)) errors.push(`${w}: 未知の timing "${ab.timing}"`);
    if (ab.oncePerTurn != null && typeof ab.oncePerTurn !== "boolean") errors.push(`${w}: oncePerTurn は真偽値`);
    if (ab.oncePerGame != null && typeof ab.oncePerGame !== "boolean") errors.push(`${w}: oncePerGame は真偽値`);
    if (!ab.label) warnings.push(`${w}: label が無いとUIに説明が出ません`);
    checkCondition(ab.condition, w, true);
  });
}

// カード直下 / ssx 内の共通能力フィールド検証
function checkAbilityFields(obj, where) {
  for (const k of obj.keywords || []) if (!KEYWORDS.has(k)) errors.push(`${where}: 未知のkeyword "${k}"`);
  for (const k of obj.hyperKeywords || []) if (!KEYWORDS.has(k)) errors.push(`${where}: 未知のhyperKeyword "${k}"`);
  for (const tr of obj.triggers || []) checkTrigger(tr, where);
  if (obj.activated) checkActivated(obj.activated, where);
  if (obj.summonFrom) checkPermissions(obj.summonFrom, where, "summonFrom", { needsZone: true });
  if (obj.freeCast) checkPermissions(Array.isArray(obj.freeCast) ? obj.freeCast : [obj.freeCast], where, "freeCast");
  if (obj.replaceLose) {
    if (!Array.isArray(obj.replaceLose)) errors.push(`${where}.replaceLose: 配列である必要があります`);
    else obj.replaceLose.forEach((r, i) => {
      const w = `${where}.replaceLose[${i}]`;
      if (r.from != null && !LOSE_CAUSES.has(r.from)) errors.push(`${w}: 未知の from "${r.from}"（${[...LOSE_CAUSES].join("/")}）`);
      if (r.to != null && r.to !== "win") errors.push(`${w}: to は "win" のみ`);
    });
  }
  if (obj.powerAttacker != null && typeof obj.powerAttacker !== "number") errors.push(`${where}: powerAttacker は数値`);
  if (obj.poweredBreaker != null && typeof obj.poweredBreaker !== "boolean") errors.push(`${where}: poweredBreaker は真偽値`);
  // powerPlus:「5000+」の表示。power は数値のままで、表示にだけ + を足す
  if (obj.powerPlus != null && typeof obj.powerPlus !== "boolean") errors.push(`${where}: powerPlus は真偽値`);
  for (const cp of obj.condPower || []) {
    if (typeof cp.amount !== "number") errors.push(`${where}.condPower: amount(数値) が必要です`);
    checkCondition(cp.condition, `${where}.condPower`);
  }
  // grantKeywords（能力を与える）と grantRace（種族を足す）は、与えるものが違うだけで
  // ルールの形は同じ（→ gameLogic の computeGranted）
  for (const [field, key] of [["grantKeywords", "keyword"], ["grantRace", "race"]]) {
    for (const rule of obj[field] || []) {
      if (field === "grantKeywords" && !KEYWORDS.has(rule.keyword)) errors.push(`${where}.grantKeywords: 未知のkeyword "${rule.keyword}"`);
      if (typeof rule[key] !== "string" || !rule[key]) errors.push(`${where}.${field}: ${key}（文字列）が必要です`);
      for (const k of Object.keys(rule)) {
        if (![key, "filter", "condition"].includes(k)) errors.push(`${where}.${field}: 未知のキー "${k}"（綴り違い？）`);
      }
      checkFilterKeys(rule.filter, `${where}.${field}`);
      checkCondition(rule.condition, `${where}.${field}`);
    }
  }
  // replaceLeave: 「離れる時、かわりに〜へ置く」
  const rls = obj.replaceLeave == null ? [] : (Array.isArray(obj.replaceLeave) ? obj.replaceLeave : [obj.replaceLeave]);
  for (const rl of rls) {
    if (typeof rl !== "object" || rl == null) { errors.push(`${where}.replaceLeave: オブジェクトで書いてください`); continue; }
    for (const k of Object.keys(rl)) {
      if (!["from","to","turnOf","filter","effects"].includes(k)) errors.push(`${where}.replaceLeave: 未知のキー "${k}"（綴り違い？）`);
    }
    // to:"effect" は「かわりに行う効果」が本体なので effects が要る。逆に他の to では書けない
    if (rl.to === "effect") {
      if (!Array.isArray(rl.effects) || rl.effects.length === 0) {
        errors.push(`${where}.replaceLeave: to:"effect" には effects（1つ以上）が必要です`);
      } else {
        rl.effects.forEach(e => checkOne(e, `${where}.replaceLeave(effect)`));
      }
    } else if (rl.effects != null) {
      errors.push(`${where}.replaceLeave: effects は to:"effect" の時だけ書けます`);
    }
    if (!LEAVE_TO.has(rl.to || "mana")) errors.push(`${where}.replaceLeave: to は ${[...LEAVE_TO].join("/")}`);
    if (rl.from != null && !LEAVE_FROM.has(rl.from)) errors.push(`${where}.replaceLeave: from は ${[...LEAVE_FROM].join("/")}`);
    if (rl.filter != null && typeof rl.filter !== "object") errors.push(`${where}.replaceLeave: filter はオブジェクト`);
  }
  // replaceEnter: 「出る時、かわりに超次元ゾーンへ置く」
  if (obj.replaceEnter != null) {
    const re = obj.replaceEnter;
    if (typeof re !== "object" || Array.isArray(re)) errors.push(`${where}.replaceEnter: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(re)) {
        if (!["who","turnOf","to","release","filter","costOver"].includes(k)) errors.push(`${where}.replaceEnter: 未知のキー "${k}"（綴り違い？）`);
      }
      if (!ENTER_TO.has(re.to)) errors.push(`${where}.replaceEnter: to は ${[...ENTER_TO].join("/")}`);
      if (re.release != null && !ENTER_RELEASE.has(re.release)) errors.push(`${where}.replaceEnter: 未知の release "${re.release}"`);
      for (const k of ["who","turnOf"]) {
        if (re[k] != null && !ENTER_WHO.includes(re[k])) errors.push(`${where}.replaceEnter: ${k} は ${ENTER_WHO.join("/")}`);
      }
      checkCostOver(re.costOver, `${where}.replaceEnter`);
      checkFilterKeys(re.filter, `${where}.replaceEnter`);
    }
  }
  // replaceShieldAdd: 「シールドゾーンに置く時、かわりに〜へ置く」
  if (obj.replaceShieldAdd != null) {
    const rs = obj.replaceShieldAdd;
    if (typeof rs !== "object" || Array.isArray(rs)) errors.push(`${where}.replaceShieldAdd: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(rs)) {
        if (!["who","turnOf","to","filter"].includes(k)) errors.push(`${where}.replaceShieldAdd: 未知のキー "${k}"（綴り違い？）`);
      }
      if (!SHIELD_ADD_TO.has(rs.to || "grave")) errors.push(`${where}.replaceShieldAdd: to は ${[...SHIELD_ADD_TO].join("/")}`);
      for (const k of ["who","turnOf"]) {
        if (rs[k] != null && !ENTER_WHO.includes(rs[k])) errors.push(`${where}.replaceShieldAdd: ${k} は ${ENTER_WHO.join("/")}`);
      }
      checkFilterKeys(rs.filter, `${where}.replaceShieldAdd`);
    }
  }
  // oniEnd: 鬼エンド（手札から、コストを支払わずにプレイする）
  if (obj.oniEnd != null) {
    const oe = obj.oniEnd;
    if (typeof oe !== "object" || Array.isArray(oe)) errors.push(`${where}.oniEnd: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(oe)) {
        if (!["on", "target", "manaHas"].includes(k)) errors.push(`${where}.oniEnd: 未知のキー "${k}"（綴り違い？）`);
      }
      if (oe.on != null && !TRIGGER_ONS.has(oe.on)) errors.push(`${where}.oniEnd: 未知の on "${oe.on}"`);
      if (oe.target != null && !TRIGGER_SCOPES.includes(oe.target)) errors.push(`${where}.oniEnd: 未知の target "${oe.target}"`);
      if (oe.target === "this") errors.push(`${where}.oniEnd: 手札のカードなので target:"this" は使えません`);
      if (oe.manaHas != null) {
        if (!Array.isArray(oe.manaHas)) errors.push(`${where}.oniEnd.manaHas: 配列である必要があります`);
        else oe.manaHas.forEach((f, i) => checkFilterKeys(f, `${where}.oniEnd.manaHas[${i}]`));
      }
    }
  }
  // grantSelfSTrigger: 革命n「シールドゾーンから手札に加えるこのカードに『S・トリガー』を与える」
  if (obj.grantSelfSTrigger != null) {
    const g = obj.grantSelfSTrigger;
    if (typeof g !== "object" || Array.isArray(g)) errors.push(`${where}.grantSelfSTrigger: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(g)) {
        if (k !== "condition") errors.push(`${where}.grantSelfSTrigger: 未知のキー "${k}"（condition のみ）`);
      }
      if (g.condition == null) errors.push(`${where}.grantSelfSTrigger: condition が必要です`);
      // 自分のシールドしか見ないので、継続能力と同じ制限（who:"self" のみ）で検査する
      checkCondition(g.condition, `${where}.grantSelfSTrigger`);
    }
  }
  // revolutionChangeCond: 革命チェンジの条件（PlayerBoard の判定に合わせる。raceContains ではなく race/races）
  if (obj.revolutionChangeCond != null) {
    const rc = obj.revolutionChangeCond;
    if (typeof rc !== "object" || Array.isArray(rc)) errors.push(`${where}.revolutionChangeCond: オブジェクトで書いてください`);
    else for (const k of Object.keys(rc)) {
      if (!["civs", "race", "races", "minCost", "minPower", "multiColor", "nameContains"].includes(k)) {
        errors.push(`${where}.revolutionChangeCond: 未知のキー "${k}"（種族は race / races）`);
      }
    }
  }
  // spellAfterCast: 唱えた後の行き先の置換（「墓地のかわりに山札の下に置く」）
  const sacs = obj.spellAfterCast == null ? [] : (Array.isArray(obj.spellAfterCast) ? obj.spellAfterCast : [obj.spellAfterCast]);
  for (const r of sacs) {
    if (typeof r !== "object" || r == null) { errors.push(`${where}.spellAfterCast: オブジェクトで書いてください`); continue; }
    for (const k of Object.keys(r)) {
      if (!["from", "to", "filter"].includes(k)) errors.push(`${where}.spellAfterCast: 未知のキー "${k}"（綴り違い？）`);
    }
    if (r.from != null && !SPELL_AFTER_CAST_FROM.has(r.from)) errors.push(`${where}.spellAfterCast: from は ${[...SPELL_AFTER_CAST_FROM].join("/")}`);
    if (!SPELL_AFTER_CAST_TO.has(r.to || "deckBottom")) errors.push(`${where}.spellAfterCast: to は ${[...SPELL_AFTER_CAST_TO].join("/")}`);
    checkFilterKeys(r.filter, `${where}.spellAfterCast`);
  }
  // staticDeny: 相手のプレイを止める常在型能力
  // 1つならオブジェクト、複数の常在型を持つなら配列で書ける
  if (obj.staticDeny != null) {
    const list = Array.isArray(obj.staticDeny) ? obj.staticDeny : [obj.staticDeny];
    list.forEach((d, i) => {
      const w = Array.isArray(obj.staticDeny) ? `${where}.staticDeny[${i}]` : `${where}.staticDeny`;
      if (!d || typeof d !== "object" || Array.isArray(d)) { errors.push(`${w}: オブジェクトで書いてください`); return; }
      for (const k of Object.keys(d)) {
        if (!["type", "filter", "label", "maxPerTurn", "condition"].includes(k)) {
          errors.push(`${w}: 未知のキー "${k}"（綴り違い？）`);
        }
      }
      if (!STATIC_DENY_TYPES.has(d.type)) errors.push(`${w}: 未知の type "${d.type}"（${[...STATIC_DENY_TYPES].join("/")}）`);
      // maxPerTurn を書かなければ全面禁止、書けば「各ターンその回数まで」
      if (d.maxPerTurn != null && (typeof d.maxPerTurn !== "number" || d.maxPerTurn < 1)) {
        errors.push(`${w}.maxPerTurn: 1以上の数値で書いてください`);
      }
      checkFilterKeys(d.filter, w);
      checkCondition(d.condition, w);
    });
  }
  // alternateCost: 「〜であれば、このカードを[X]支払って召喚／唱えてもよい」
  if (obj.alternateCost != null) {
    const a = obj.alternateCost;
    if (typeof a !== "object" || Array.isArray(a)) errors.push(`${where}.alternateCost: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(a)) {
        if (!["cost", "civs", "condition"].includes(k)) errors.push(`${where}.alternateCost: 未知のキー "${k}"（綴り違い？）`);
      }
      if (typeof a.cost !== "number" || a.cost < 0) errors.push(`${where}.alternateCost.cost: 0以上の数値で書いてください`);
      if (!Array.isArray(a.civs) || !a.civs.length) errors.push(`${where}.alternateCost.civs: 文明の配列が必要です（文明を問わないなら ["colorless"]）`);
      else for (const c of a.civs) if (!CIVS.has(c)) errors.push(`${where}.alternateCost.civs: 未知の文明 "${c}"`);
      checkCondition(a.condition, `${where}.alternateCost`);
    }
  }
  // grantShieldSTrigger: シールドゾーンの**他の**カードに S・トリガーを与える（配列＝OR）
  if (obj.grantShieldSTrigger != null) {
    const list = obj.grantShieldSTrigger;
    if (!Array.isArray(list)) errors.push(`${where}.grantShieldSTrigger: 配列で書いてください（要素どうしは OR）`);
    else list.forEach((r, i) => {
      const w = `${where}.grantShieldSTrigger[${i}]`;
      if (!r || typeof r !== "object" || Array.isArray(r)) { errors.push(`${w}: オブジェクトで書いてください`); return; }
      for (const k of Object.keys(r)) if (k !== "filter") errors.push(`${w}: 未知のキー "${k}"（綴り違い？）`);
      if (!r.filter) errors.push(`${w}: filter が必要です（何に与えるか）`);
      checkFilterKeys(r.filter, w);
    });
  }
  // ddd: D・D・D（手札から、指定のコストを支払ってプレイする）
  if (obj.ddd != null) {
    const d = obj.ddd;
    if (typeof d !== "object" || Array.isArray(d)) errors.push(`${where}.ddd: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(d)) {
        if (!["on", "target", "cost"].includes(k)) errors.push(`${where}.ddd: 未知のキー "${k}"（綴り違い？）`);
      }
      if (d.on != null && !TRIGGER_ONS.has(d.on)) errors.push(`${where}.ddd: 未知の on "${d.on}"`);
      if (d.target != null && !TRIGGER_SCOPES.includes(d.target)) errors.push(`${where}.ddd: 未知の target "${d.target}"`);
      if (d.target === "this") errors.push(`${where}.ddd: 手札のカードなので target:"this" は使えません`);
      // cost は alternateCost と同じ形（{cost, civs}）。支払いが本体なので必須にする
      if (typeof d.cost !== "object" || d.cost == null || Array.isArray(d.cost)) {
        errors.push(`${where}.ddd: cost（{cost, civs} のオブジェクト）が必要です`);
      } else {
        for (const k of Object.keys(d.cost)) {
          if (!["cost", "civs"].includes(k)) errors.push(`${where}.ddd.cost: 未知のキー "${k}"（綴り違い？）`);
        }
        if (typeof d.cost.cost !== "number") errors.push(`${where}.ddd.cost: cost（数値）が必要です`);
        if (d.cost.civs != null) {
          if (!Array.isArray(d.cost.civs)) errors.push(`${where}.ddd.cost.civs: 配列である必要があります`);
          else for (const cv of d.cost.civs) if (!CIVS.has(cv)) errors.push(`${where}.ddd.cost.civs: 未知のciv "${cv}"`);
        }
      }
    }
  }
  // attackChance: アタック・チャンス（自分の指定のクリーチャーが攻撃する時、手札から無料で実行）
  if (obj.attackChance != null) {
    const ac = obj.attackChance;
    if (typeof ac !== "object" || Array.isArray(ac)) errors.push(`${where}.attackChance: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(ac)) {
        if (!["on", "target", "filter"].includes(k)) errors.push(`${where}.attackChance: 未知のキー "${k}"（綴り違い？）`);
      }
      if (ac.on != null && !TRIGGER_ONS.has(ac.on)) errors.push(`${where}.attackChance: 未知の on "${ac.on}"`);
      if (ac.target != null && !TRIGGER_SCOPES.includes(ac.target)) errors.push(`${where}.attackChance: 未知の target "${ac.target}"`);
      if (ac.target === "this") errors.push(`${where}.attackChance: 手札のカードなので target:"this" は使えません`);
      // filter は「攻撃したクリーチャー」に掛かる（指定のクリーチャー）
      checkFilterKeys(ac.filter, `${where}.attackChance`);
    }
  }
  // ninjaStrike: ニンジャ・ストライクN（X）
  if (obj.ninjaStrike != null) {
    const ns = obj.ninjaStrike;
    if (typeof ns !== "object" || Array.isArray(ns)) errors.push(`${where}.ninjaStrike: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(ns)) {
        if (!["count", "civ", "target"].includes(k)) errors.push(`${where}.ninjaStrike: 未知のキー "${k}"（綴り違い？）`);
      }
      if (typeof ns.count !== "number") errors.push(`${where}.ninjaStrike: count（マナの枚数、数値）が必要です`);
      if (ns.civ != null && !CIVS.has(ns.civ)) errors.push(`${where}.ninjaStrike: 未知のciv "${ns.civ}"`);
      if (ns.target != null && !TRIGGER_SCOPES.includes(ns.target)) errors.push(`${where}.ninjaStrike: 未知の target "${ns.target}"`);
      if (ns.target === "this") errors.push(`${where}.ninjaStrike: 手札のカードなので target:"this" は使えません`);
      // 「相手のクリーチャーが攻撃またはブロックした時」が契機なので on は書けない
    }
  }
  // jCrime: Jクライム。「このクリーチャーが攻撃する時、これと自分の墓地にある
  // 指定のクリーチャー1体を入れ替えてもよい」。能力を持つのは**攻撃クリーチャー**の側で、
  // filter は入れ替える相手（墓地のカード）に掛かる
  if (obj.jCrime != null) {
    const jc = obj.jCrime;
    if (typeof jc !== "object" || Array.isArray(jc)) errors.push(`${where}.jCrime: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(jc)) {
        if (k !== "filter") errors.push(`${where}.jCrime: 未知のキー "${k}"（コストは filter.maxCost に書きます）`);
      }
      if (!jc.filter) errors.push(`${where}.jCrime: filter（入れ替える墓地のカードの条件）が必要です`);
      checkFilterKeys(jc.filter, `${where}.jCrime`);
    }
  }
  // invasionCond: 侵略。「指定の特性を持つ自分のクリーチャーが攻撃する時、その上に重ねる」
  if (obj.invasionCond != null) {
    const iv = obj.invasionCond;
    if (typeof iv !== "object" || Array.isArray(iv)) errors.push(`${where}.invasionCond: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(iv)) {
        if (k !== "filter") errors.push(`${where}.invasionCond: 未知のキー "${k}"（綴り違い？）`);
      }
      if (!iv.filter) errors.push(`${where}.invasionCond: filter（攻撃クリーチャーの条件）が必要です`);
      checkFilterKeys(iv.filter, `${where}.invasionCond`);
    }
    if (!(obj.keywords || []).includes("invasion")) {
      errors.push(`${where}: invasionCond を書くなら keywords に "invasion" も要ります`);
    }
  }
  // recycle: 自分の墓地から、リサイクル・コストを支払って唱える
  if (obj.recycle != null) {
    const rc = obj.recycle;
    if (typeof rc !== "object" || Array.isArray(rc)) errors.push(`${where}.recycle: オブジェクトで書いてください`);
    else {
      for (const k of Object.keys(rc)) {
        if (!["cost", "civs"].includes(k)) errors.push(`${where}.recycle: 未知のキー "${k}"（綴り違い？）`);
      }
      if (typeof rc.cost !== "number") errors.push(`${where}.recycle: cost（数値）が必要です`);
      if (rc.civs != null) {
        if (!Array.isArray(rc.civs)) errors.push(`${where}.recycle.civs: 配列である必要があります`);
        else for (const cv of rc.civs) if (!CIVS.has(cv)) errors.push(`${where}.recycle.civs: 未知のciv "${cv}"`);
      }
    }
  }
  const cr = obj.costReduce;
  if (cr) {
    for (const z of cr.zones || []) if (!COST_REDUCE_ZONES.has(z)) errors.push(`${where}.costReduce: 未知のzone "${z}"`);
    if (cr.amount == null && cr.amountPer == null) errors.push(`${where}.costReduce: amount か amountPer が必要です`);
    if (cr.amount != null && typeof cr.amount !== "number") errors.push(`${where}.costReduce: amount は数値`);
    if (cr.amountPer && !AMOUNT_PER_ZONES.has(cr.amountPer.zone)) errors.push(`${where}.costReduce.amountPer: 未知のzone "${cr.amountPer.zone}"`);
    checkCondition(cr.condition, `${where}.costReduce`, false, true);
  }
}

// カード直下に書けるキー。ABILITY_KEYS（ssx にも書ける能力）に、カード固有のものを足したもの。
// ここに無いキーはエラーにして、綴り違いが静かに無視されるのを防ぐ。
const CARD_KEYS = new Set([...ABILITY_KEYS,
  "id","name","race","cost","power","type","civ","effect","psychic",
  "evolution","ssx","spellSide","awakenSide","finalRevolution","revolutionChangeCond","gZero",
  "alternateCost","oniEnd","ddd","attackChance","ninjaStrike","invasionCond","jCrime","staticDeny","reactivePassive","spellAfterCast","grantSelfSTrigger","grantShieldSTrigger","powerPlus",
  // ハイパーモード関連
  "hyperMode","hyperOnAttack","hyperOnTargeted","hyperUnlock","zRush",
  // その他の常在・置換
  "cantAttackPlayer","faceUpLeaveTo","endOfTurnEffect",
]);

const seenIds = new Map();
const seenNames = new Map();
for (const c of cards) {
  const tag = `id=${c.id}(${c.name})`;
  if (seenIds.has(c.id)) errors.push(`id重複: ${c.id}（${seenIds.get(c.id)} と ${c.name}）`);
  seenIds.set(c.id, c.name);
  if (seenNames.has(c.name)) warnings.push(`name重複: "${c.name}"（id ${seenNames.get(c.name)} と ${c.id}）`);
  seenNames.set(c.name, c.id);

  // power を持たない種別（呪文・タマシード・城・フィールド）は power 必須から外す
  const NO_POWER = new Set(["spell", "tamaseed", "castle", "field"]);
  const required = ["id","name","type","civ","cost","keywords","effect"];
  if (!NO_POWER.has(c.type)) required.push("power");
  for (const k of required) if (!(k in c)) errors.push(`${tag}: 必須フィールド欠落 "${k}"`);
  for (const k of Object.keys(c)) if (!CARD_KEYS.has(k)) errors.push(`${tag}: カード直下の未知のキー "${k}"（綴り違い？）`);
  if (c.type && !TYPES.has(c.type)) errors.push(`${tag}: 未知のtype "${c.type}"`);
  if (c.type === "field" && c.power != null) warnings.push(`${tag}: フィールドにパワーはありません`);
  if (c.psychic != null && typeof c.psychic !== "boolean") errors.push(`${tag}: psychic は true/false で書いてください`);
  const civs = Array.isArray(c.civ) ? c.civ : [c.civ];
  for (const cv of civs) if (!CIVS.has(cv)) errors.push(`${tag}: 未知のciv "${cv}"`);

  // on:"cast"（呪文の本体）はカードが呪文の時だけ。ツインパクトは呪文面（spellSide）に書く
  for (const tr of c.triggers || []) {
    if (tr.on !== "cast") continue;
    if (c.type !== "spell") errors.push(`${tag}: on:"cast" は type:"spell" のカードにだけ書けます（ツインパクトは spellSide へ）`);
  }

  // カード直下の能力フィールド（keywords / triggers / activated / condPower / costReduce ...）
  checkAbilityFields(c, tag);

  // 進化（進化元のゾーンと枚数）
  if (c.evolution) {
    const ev = c.evolution;
    // NEO進化は「重ねてもよい」＝進化するかしないかが任意なので、進化クリーチャーではない。
    // 「進化ではないクリーチャー」を指す効果に当たったままにするため type は "creature" にする
    if (ev.neo) {
      if (c.type === "evo_creature") errors.push(`${tag}.evolution: neo と type:"evo_creature" は併用できません（NEO進化は type:"creature"）`);
      if (ev.neo !== true && ev.neo !== "g") errors.push(`${tag}.evolution: neo は true か "g"（G-NEO進化）`);
    } else if (c.type !== "evo_creature") {
      warnings.push(`${tag}: evolution があるのに type が "evo_creature" ではありません`);
    }
    if (ev.civFilter != null || ev.raceContains != null)
      errors.push(`${tag}.evolution: civFilter/raceContains の直書きは廃止（filter:{civ,raceContains,…} へ移行してください）`);
    if (ev.zone != null && !EVOLUTION_ZONES.has(ev.zone)) errors.push(`${tag}.evolution: 未知の zone "${ev.zone}"（${[...EVOLUTION_ZONES].join("/")}）`);
    if (ev.count != null && ev.min != null) errors.push(`${tag}.evolution: count と min は同時に指定できません`);
    for (const k of ["count", "min"]) if (ev[k] != null && typeof ev[k] !== "number") errors.push(`${tag}.evolution: ${k} は数値`);
    for (const k of Object.keys(ev)) if (!EVOLUTION_KEYS.has(k)) errors.push(`${tag}.evolution: 未知のキー "${k}"（${[...EVOLUTION_KEYS].join("/")}）`);
  }

  // 超魂X(SSX): 任意の能力フィールドを持てる。中身の検証は通常の能力と同じ
  if (c.ssx) {
    if (typeof c.ssx !== "object" || Array.isArray(c.ssx)) {
      errors.push(`${tag}.ssx: オブジェクトである必要があります`);
    } else {
      for (const k of Object.keys(c.ssx)) {
        if (!ABILITY_KEYS.has(k)) errors.push(`${tag}.ssx: "${k}" は能力フィールドではありません（ssx に書けるのは ${[...ABILITY_KEYS].join("/")}）`);
      }
      checkAbilityFields(c.ssx, `${tag}.ssx`);
      if (Object.keys(c.ssx).length === 0) warnings.push(`${tag}.ssx: 中身が空です`);
    }
  }
  // 旧記法。triggers の on:"creaturePutBz"（cip）/ on:"cast"（呪文の本体）へ移行済み
  if ("autoEffect" in c) errors.push(`${tag}: autoEffect は廃止されました（cip は triggers:[{on:"creaturePutBz"}]、呪文は triggers:[{on:"cast"}] へ）`);
  if (c.spellSide) {
    if ("autoEffect" in c.spellSide) errors.push(`${tag}.spellSide: autoEffect は廃止されました（triggers:[{on:"cast"}] へ）`);
    for (const tr of c.spellSide.triggers || []) {
      checkTrigger(tr, `${tag}.spellSide`);
      // 呪文面は「唱えた時の効果」しか持てない（クリーチャー面の能力は card 直下に書く）
      if (tr.on !== "cast") errors.push(`${tag}.spellSide: 呪文面に書けるのは on:"cast" だけです（"${tr.on}" は card 直下へ）`);
    }
  }
  // awakenSide: 覚醒後の面（サイキック・クリーチャー）。両面ともクリーチャーの面なので、
  // 名前とパワーは必須。裏返すのは awaken / unawaken 効果で行う
  if (c.awakenSide) {
    if (!c.psychic) errors.push(`${tag}: awakenSide を書けるのは psychic:true のカードだけです`);
    if (typeof c.awakenSide !== "object" || Array.isArray(c.awakenSide)) {
      errors.push(`${tag}.awakenSide: オブジェクトで書いてください`);
    } else {
      for (const k of Object.keys(c.awakenSide)) {
        if (!AWAKEN_SIDE_KEYS.has(k)) errors.push(`${tag}.awakenSide: 未知のキー "${k}"（綴り違い？）`);
      }
      if (!c.awakenSide.name) errors.push(`${tag}.awakenSide: name が必要です`);
      if (typeof c.awakenSide.power !== "number") errors.push(`${tag}.awakenSide: power（数値）が必要です`);
      // keywords / triggers など能力まわりの検査は checkAbilityFields が一括で見る
      checkAbilityFields(c.awakenSide, `${tag}.awakenSide`);
    }
  }
  checkEffect(c.finalRevolution, `${tag}.finalRevolution`);
}

// デッキ参照チェック
try {
  const decks = await import(path.join(root, "src", "decks.js"));
  const ids = new Set(cards.map(c => c.id));
  for (const [name, arr] of Object.entries(decks)) {
    if (!Array.isArray(arr)) continue;
    const missing = [...new Set(arr)].filter(id => !ids.has(id));
    if (missing.length) errors.push(`decks.js ${name}: 存在しないid ${missing.join(",")}`);
    if (arr.length !== 40) warnings.push(`decks.js ${name}: ${arr.length}枚（40枚でない）`);
  }
} catch (e) { warnings.push(`decks.js を検証できませんでした: ${e.message}`); }

for (const w of warnings) console.warn("⚠", w);
for (const e of errors) console.error("❌", e);
console.log(`\n${cards.length}枚を検証。エラー ${errors.length} / 警告 ${warnings.length}`);
process.exit(errors.length ? 1 : 0);
