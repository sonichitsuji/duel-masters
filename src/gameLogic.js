import { CIV, CIVS } from "./constants";

// ===========================
// HELPERS
// ===========================
let _uid = 1;
export const mkUid = () => `c${_uid++}`;
// 同梱カードは 1〜200、ユーザーが追加したカードは 201〜 を使う
let _cardId = 200;
export const mkCardId = () => ++_cardId;
// 保存済みDBを読み直した後に呼ぶ。既存の最大idより後ろから採番を再開する
export function syncCardIdSeed(cardDb) {
  for (const c of cardDb || []) if (Number.isFinite(c?.id) && c.id > _cardId) _cardId = c.id;
}

export function shuffle(arr) {
  const a=[...arr];
  for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
  return a;
}

export function makeDeckFromList(cardIds, cardDb) {
  return shuffle(cardIds.map(id=>{
    const base=cardDb.find(c=>c.id===id)||cardDb[0];
    return {...base,uid:mkUid(),tapped:false,summonedThisTurn:false};
  }));
}

export function defaultDeckIds(cardDb) {
  const pool=cardDb.slice(0,15).map(c=>c.id);
  const ids=[];
  for(let i=0;ids.length<40;i++) ids.push(pool[i%pool.length]);
  return ids;
}

// hyperIds: 超次元ゾーンのカード。デッキ40枚の**外**に用意するので、山札には混ざらない。
// 超次元ゾーンは公開領域なので最初から表向きで置く。
export function initPlayerState(deckIds, cardDb, hyperIds = []) {
  const deck=makeDeckFromList(deckIds, cardDb);
  const hyper=makeDeckFromList(hyperIds, cardDb).map(c=>({...c, faceUp:true}));
  return {deck:deck.slice(10),hand:deck.slice(5,10),shields:deck.slice(0,5),battle:[],mana:[],grave:[],hyper};
}

// サイキック・クリーチャーは、対戦中はバトルゾーンか超次元ゾーンのどちらかにしか存在できない。
// どの経路で離れても、一旦その行き先に置かれてから、すぐ超次元ゾーンへ移動する。
// これは置換ではなく**ルール上の優先処理**なので、例外処理で中止できる形にはしない。
// 状況起因処理として呼ぶので、移すものが無ければ同じ state をそのまま返す（再描画を増やさない）。
export const PSYCHIC_STRAY_ZONES = ["grave", "mana", "hand", "shields", "deck"];
export function returnPsychicsHome(state) {
  if (!state) return { state, returned: [] };
  const returned = [];
  const next = { ...state };
  for (const z of PSYCHIC_STRAY_ZONES) {
    const list = state[z] || [];
    const stay = list.filter(c => { if (c.psychic) { returned.push(c); return false; } return true; });
    if (stay.length !== list.length) next[z] = stay;
  }
  if (!returned.length) return { state, returned };
  // 超次元ゾーンは公開領域なので表向きで戻す。盤面にいた間の名残は落とす
  next.hyper = [...(state.hyper || []), ...returned.map(c => ({
    ...c, tapped: false, faceUp: true, awakened: false,
    enteredThisTurn: false, summonedThisTurn: false, hyperMode: false, tempBuff: undefined,
  }))];
  return { state: next, returned };
}

// civs: 単色="fire" or 多色=["fire","nature"]
// 文明は常に正規順（光→水→闇→火→自然 = CIVS の順）に並べ替えて返す
export function getCardCivs(card){
  const arr = Array.isArray(card.civ) ? [...card.civ] : [card.civ];
  return arr.sort((a,b)=>CIVS.indexOf(a)-CIVS.indexOf(b));
}

// カードは文明の色で全面を塗る。単色も多色も同じ規則で、色数ぶん \ 方向(左上→右下)に等分する
// （単色は等分が1つ、つまりベタ塗り1色になる）。
// 各文明はベタ塗りの平坦域を持ち、境界付近だけ細くグラデーションで混ぜる(色はくっきり分かれる)。
// 鮮やかな color のままでは上に乗る文字が読めないので、少し暗く落としてから塗る。
export function makeCardBg(civs) {
  const n = civs.length;
  const margin = 5; // 境界の混色域の半幅(%)。小さいほど色の境目がくっきりする。
  const stops = [];
  civs.forEach((civ, i) => {
    const col = `color-mix(in srgb, ${CIV[civ]?.color || '#08080f'} 70%, #000)`;
    const start = 100 * i / n;
    const end = 100 * (i + 1) / n;
    const p1 = i === 0 ? start : start + margin;
    const p2 = i === n - 1 ? end : end - margin;
    stops.push(`${col} ${Math.round(p1)}%`, `${col} ${Math.round(p2)}%`);
  });
  // 225deg = "to bottom left": 分割線が \ 方向、先頭色が上側・末尾色が下側
  return `linear-gradient(225deg, ${stops.join(', ')})`;
}

// カードに印刷されている名前。ツインパクトは「クリーチャー名 / 呪文名」の1枚のカードなので、
// 表示では両面の名前を並べる。card.name（クリーチャー面の名前）は識別子として使い続けるので、
// ログや nameContains の判定はこれを通さないこと。
export function cardDisplayName(card){
  if(!card) return "";
  // 覚醒しているサイキックは覚醒後の名前を見せる（→ cardFace）
  const face = cardFace(card);
  if(card.type==="twinpact"&&card.spellSide?.name) return `${face.name} / ${card.spellSide.name}`;
  return face.name || "";
}

// マナゾーンに置かれたカードが供給する文明。
// ツインパクトはバトルゾーン以外では両方の面の特性を持つので、
// マナゾーンではクリーチャー面と呪文面の**どちらの文明としても**使える。
export function getManaCivs(card){
  const civs=getCardCivs(card);
  if(card?.type!=="twinpact"||!card.spellSide?.civ) return civs;
  const spell=Array.isArray(card.spellSide.civ)?card.spellSide.civ:[card.spellSide.civ];
  return [...new Set([...civs,...spell])].sort((a,b)=>CIVS.indexOf(a)-CIVS.indexOf(b));
}

export function canPayCost(mana,card,costSource,opts={}){
  const effectiveCost=costSource?getEffectiveCost(card,costSource,opts):card.cost;
  const untapped=mana.filter(c=>!c.tapped);
  if(untapped.length<effectiveCost) return {ok:false,reason:`マナ不足 (必要:${effectiveCost} / 利用可能:${untapped.length})`};
  if(effectiveCost===0) return {ok:true};
  // 無色は文明ではないので、特定の文明のマナを要求しない（コストの数だけ払えばよい）
  const civs=getCardCivs(card).filter(civ=>civ!=="colorless");
  for(const civ of civs){
    if(!untapped.some(c=>getManaCivs(c).includes(civ))){
      return {ok:false,reason:`${CIV[civ]?.label}文明のマナが必要です`};
    }
  }
  return {ok:true};
}

export function tapManaByUids(mana,uids){
  return mana.map(c=>uids.includes(c.uid)?{...c,tapped:true}:c);
}

// costReduce の軽減元がどのゾーンにいれば有効か（未指定時の既定）
// バトルゾーン＋シールドゾーンの表向きカード（=継続能力が有効な場所）
export const COST_REDUCE_DEFAULT_ZONES = ["bz", "shield"];

// 軽減元になりうるカードを {card, zone} の形で集める。
// source は プレイヤー状態オブジェクト（推奨）か、後方互換のバトルゾーン配列。
export function collectCostReduceSources(source) {
  if (!source) return [];
  if (Array.isArray(source)) return source.map(c => ({ card: c, zone: "bz" }));
  const out = [];
  for (const c of source.battle || []) out.push({ card: effectiveCard(c), zone: "bz" });
  for (const c of source.shields || []) if (c.faceUp) out.push({ card: effectiveCard(c), zone: "shield" });
  for (const c of source.mana   || []) out.push({ card: c, zone: "mana" });
  for (const c of source.grave  || []) out.push({ card: c, zone: "grave" });
  for (const c of source.hand   || []) out.push({ card: c, zone: "hand" });
  return out;
}

// カードのフィルタ判定（gameLogic 内で完結。engine/effects の matchFilter と同じ語彙のうち、
// ctx(変数参照)を必要としないものだけを扱う）
// civ / raceContains / nameContains / keyword / type は配列で書くと「いずれか」(OR) になる
const anyOf = (v, test) => (Array.isArray(v) ? v.some(test) : test(v));

// 種族の判定。印刷された race に加えて、他のカードから足された種族（grantRace）も見る。
// 付与ぶんは盤面が要るので、候補を集める時点で card.grantedRaces に載せてある
// （→ engine/effects の getEffectCandidates）。engine 側の matchFilter と同じ語彙。
export const cardHasRace = (card, race) =>
  !!card.race?.includes(race) || !!card.grantedRaces?.includes(race);

// ツインパクトは「クリーチャーであり呪文でもある」。どちらの特性も参照できるので、
// 「墓地からクリーチャーを手札に戻す」でも「墓地から呪文を唱える」でも対象になる。
// ただしプレイ中はどちらの面かが確定するので、その時は card.side("creature"/"spell") を見る。
// （バトルゾーンのツインパクトも side を持たないため type:"spell" に一致するが、
//   バトルゾーンの呪文を探す効果は存在しないため実害はない）
export function isCreatureSide(card) {
  if (card.side) return card.side === "creature";
  return card.type === "creature" || card.type === "evo_creature" || card.type === "twinpact";
}
function isSpellSide(card) {
  if (card.side) return card.side === "spell";
  return card.type === "spell" || card.type === "twinpact";
}

function matchesType(card, t) {
  if (t === "creature") return isCreatureSide(card);
  if (t === "nonCreature") return !isCreatureSide(card);
  if (t === "nonEvoCreature") return card.side ? card.side === "creature"
                                               : (card.type === "creature" || card.type === "twinpact");
  if (t === "element") return isElement(card);
  if (t === "spell") return isSpellSide(card);
  return card.type === t;
}

export function matchCardFilter(card, filter) {
  if (!filter) return true;
  // side: ツインパクトのどちらの面としてプレイしているか（"creature" / "spell"）
  if (filter.side && card.side !== filter.side) return false;
  // uid:「今選んだそのカード」。matchFilter と同じ語彙（選択の結果を保存する側が焼き込む）
  if (filter.uid && !anyOf(filter.uid, u => u === card.uid)) return false;
  if (filter.raceContains && !anyOf(filter.raceContains, x => cardHasRace(card, x))) return false;
  if (filter.nameContains && !anyOf(filter.nameContains, x => !!card.name?.includes(x))) return false;
  if (filter.civ && !anyOf(filter.civ, x => getCardCivs(card).includes(x))) return false;
  if (filter.keyword && !anyOf(filter.keyword, x => hasKeyword(card, x))) return false;
  if (filter.multiColor && !(Array.isArray(card.civ) && card.civ.length >= 2)) return false;
  if (filter.creatureOnly && !isCreatureSide(card)) return false;
  if (filter.type && !anyOf(filter.type, t => matchesType(card, t))) return false;
  // cost はちょうどその値（「選んだ数字と同じコストの呪文」等）。matchFilter と同じ語彙
  if (filter.cost != null && card.cost !== filter.cost) return false;
  if (filter.maxCost != null && !(card.cost <= filter.maxCost)) return false;
  if (filter.minCost != null && !(card.cost >= filter.minCost)) return false;
  if (filter.maxPower != null && !((card.power || 0) <= filter.maxPower)) return false;
  if (filter.minPower != null && !((card.power || 0) >= filter.minPower)) return false;
  if (filter.hasCip != null && hasPlayTrigger(card) !== !!filter.hasCip) return false;
  // psychic: サイキック・クリーチャーかどうか。matchFilter と同じ語彙
  if (filter.psychic != null && !!card.psychic !== !!filter.psychic) return false;
  // evolution: いま進化クリーチャーか。matchFilter と同じ語彙（→ isEvolutionNow）
  if (filter.evolution != null && isEvolutionNow(card) !== !!filter.evolution) return false;
  // neo: NEO進化能力を**持つ**カードか（NEOクリーチャー）。evolution は「いま進化クリーチャーか」
  // なので手札のカードには効かない。コスト軽減のように手札を見る用途はこちらを使う
  if (filter.neo != null && !!evolutionSpec(card)?.neo !== !!filter.neo) return false;
  // not: 「〜ではない」。1つでも一致したら弾く（配列なら「そのどれにも当てはまらない」）
  if (filter.not && anyOf(filter.not, sub => matchCardFilter(card, sub))) return false;
  return true;
}
const costReduceMatches = matchCardFilter;

// ゾーン内の該当カード枚数（costReduce.amountPer や condition の cardCount の「〜枚」）。
// zone:"evolutionBase" は「今回の召喚で実際に重ねる進化元の数」で、盤面のゾーンではなく
// opts から取る（プレイ時にしか決まらない値なので、渡されなければ 0）。
export function countCardsInZone(state, spec, opts) {
  if (spec?.zone === "evolutionBase") return opts?.evolutionBaseCount || 0;
  if (!state || !spec) return 0;
  const list = { grave: state.grave, mana: state.mana, hand: state.hand,
                 bz: state.battle, shield: state.shields, deck: state.deck }[spec.zone] || [];
  return list.filter(c => matchCardFilter(c, spec.filter)).length;
}

// card をプレイする際の実効コスト。
// source: プレイヤー状態（複数ゾーンの軽減元を見る）／配列（旧: バトルゾーンのみ）
// opts.evolutionBaseCount: 今回の召喚で重ねる進化元の枚数（進化元を選ぶ前は最大値を渡す）
export function getEffectiveCost(card, source, opts = {}) {
  const sources = collectCostReduceSources(source);
  if (sources.length === 0) return card.cost;
  const ownerState = Array.isArray(source) ? null : source;
  let cost = card.cost;
  for (const { card: c, zone } of sources) {
    if (!c.costReduce) continue;
    const { amount, amountPer, filter, min, zones, condition } = c.costReduce;
    if (!(zones || COST_REDUCE_DEFAULT_ZONES).includes(zone)) continue;
    // filter.self: 「このクリーチャーの召喚コストを〜」= 軽減元自身にだけ効く
    if (filter?.self && c.uid !== card.uid) continue;
    if (!costReduceMatches(card, filter)) continue;
    // condition:「〜であれば」。継続能力なので相手の盤面は見られない（who:"self" 相当）。
    // opts を渡すのはここだけ（「NEO進化として召喚するなら」が今回重ねる枚数を見るため）
    if (condition && !checkGrantCondition(condition, ownerState, c, null, opts)) continue;
    // amountPer: 「〜1枚につき1少なくする」のような可変軽減
    const n = amountPer ? countCardsInZone(ownerState, amountPer, opts) : (amount || 0);
    cost = Math.max(min ?? 0, cost - n);
  }
  // 下限は文明数（2色カードは各文明のマナを最低1つずつ支払う必要があるため）。
  // 無色は文明ではないので数えない
  return Math.max(cost, getCardCivs(card).filter(civ=>civ!=="colorless").length);
}

export function extractManyFromBattle(battle, uids) {
  const uidSet = new Set(uids);
  const extracted = [];
  battle.forEach(card => {
    if (!uidSet.has(card.uid)) return;
    extracted.push(...[card, ...(card.evolutionBase || [])].map(({evolutionBase, ...c}) => c));
  });
  return { newBattle: battle.filter(c => !uidSet.has(c.uid)), extracted };
}

export function extractFromBattle(battle, uid) {
  return extractManyFromBattle(battle, [uid]);
}

// 下に敷かれたカードは、重なりの情報を持たない平らなカードとして扱う
const stripStack = card => {
  const c = { ...card };
  delete c.evolutionBase; delete c.tempBuff; delete c.hyperMode;
  delete c.grantedRaces; delete c.faceUp;
  return c;
};

// 一番上が離れた後、残った進化元の一番上が新しい本体に昇格する。
// 名前も能力も入れ替わるが、同じ場所に居続けているので、位置と状態
// （タップ・そのターンに出たか・攻撃できるか）はそのクリーチャーのものを引き継ぐ。
// 下にカードが残っていても進化クリーチャーではない（unstacked → isEvolutionNow）。
function promoteCard(card, from, below) {
  const out = { ...stripStack(card),
    tapped: !!from.tapped,
    summonedThisTurn: !!from.summonedThisTurn,
    enteredThisTurn: !!from.enteredThisTurn,
    cantAttackThisTurn: !!from.cantAttackThisTurn,
    unstacked: true,
  };
  if (below.length) out.evolutionBase = below;
  return out;
}

// バトルゾーンから「カード1枚だけ」を取り除く（zone:"bzCards"）。
// 進化クリーチャーは何枚ものカードが重なった1体なので、「カードを選ぶ」効果は
// 一番上の1枚か、進化元の1枚だけを動かせる。
// 一番上を取り除くと、残った進化元の一番上が新しい本体に昇格する。
// 単独でバトルゾーンに存在できないカード（呪文など）は、存在できるものが
// 一番上に来るまで上から順に墓地へ置く。
//   extracted … 選ばれて動くカード
//   fellOff   … ルール上の後始末で墓地へ置かれるカード
//   topUids  … 選ばれたうち「一番上」だったもの（＝そのエレメントが離れた）
export function extractCardsFromBattle(battle, uids) {
  const uidSet = new Set(uids);
  const extracted = [], fellOff = [], topUids = [], newBattle = [];
  for (const card of battle) {
    const under = card.evolutionBase || [];
    const taken = under.filter(c => uidSet.has(c.uid));
    let rest = under.filter(c => !uidSet.has(c.uid));
    if (!uidSet.has(card.uid)) {
      // 進化元だけを抜いた。本体はそのまま残る
      extracted.push(...taken.map(stripStack));
      newBattle.push(taken.length ? { ...card, evolutionBase: rest } : card);
      continue;
    }
    // 一番上が離れた＝そのエレメントがバトルゾーンを離れた
    topUids.push(card.uid);
    extracted.push(stripStack(card), ...taken.map(stripStack));
    // 単独で存在できるカードが一番上に来るまで、上から順に墓地へ
    while (rest.length && !isElement(rest[0])) {
      fellOff.push(stripStack(rest[0]));
      rest = rest.slice(1);
    }
    if (!rest.length) continue;   // 昇格できるカードが無い＝盤面から消える
    newBattle.push(promoteCard(rest[0], card, rest.slice(1)));
  }
  return { newBattle, extracted, fellOff, topUids };
}

// S・トリガーとして実行できる面を返す（無ければ null）。
// ツインパクトは呪文面だけが「S・トリガー」を持つことがあるので、その場合は呪文面を返す。
// ownerState を渡すと「革命2：〜このカードに『S・トリガー』を与える」（grantSelfSTrigger）も見る。
// シールドの枚数を見る条件なので、判定は「手札に加わった後」の状態で行うこと。
export function sTriggerSide(card, ownerState) {
  if (!card) return null;
  if (hasKeyword(card, "sTrigger") || selfSTriggerGranted(card, ownerState)
    || shieldSTriggerGranted(card, ownerState)) return card;
  if (card.spellSide?.keywords?.includes("sTrigger")) return { ...card, ...card.spellSide, uid: card.uid, side: "spell" };
  return null;
}

// 革命n:「自分のシールドゾーンから手札に加えるこのカードに『S・トリガー』を与える」。
// 通常の grantKeywords はバトルゾーン＋表向きシールドしか見ないので、そこには乗せられない。
//   grantSelfSTrigger: { condition: { type:"shieldCount", who:"self", max:2 } }
export function selfSTriggerGranted(card, ownerState) {
  const rule = effectiveCard(card)?.grantSelfSTrigger;
  if (!rule || !ownerState) return false;
  return checkGrantCondition(rule.condition, ownerState, card);
}

// 「自分のシールドゾーンにあるNEOクリーチャーと進化クリーチャーすべてに『S・トリガー』を与える」。
// grantKeywords は受け手がバトルゾーンのカードに限られるので、シールドには届かない（→ computeGranted）。
// grantSelfSTrigger が「自分1枚だけ」なのに対し、こちらは**他のカード**に配る。
//   grantShieldSTrigger: [{ filter }]  … 配列は OR（どれか1つに当てはまれば与える）
// 付与元はバトルゾーン＋表向きシールド（継続能力が働く場所。grantKeywords の granter と同じ）。
export function shieldSTriggerGranted(card, ownerState) {
  if (!card || !ownerState) return false;
  const granters = [...(ownerState.battle || []), ...((ownerState.shields || []).filter(s => s.faceUp))];
  for (const g of granters) {
    for (const rule of effectiveCard(g)?.grantShieldSTrigger || []) {
      if (matchCardFilter(card, rule.filter)) return true;
    }
  }
  return false;
}

// 代替コスト:「〜であれば、このカードを[無色(2)]支払って召喚してもよい」。
//   alternateCost: { cost, civs, condition }
// condition は継続能力と同じ共通語彙（checkGrantCondition）で見る。
// civs は「それぞれ1枚以上必要な文明」。["colorless"] と書けば文明を問わない枚数だけの支払いになる。
export function alternateCostAvailable(card, ownerState) {
  const alt = effectiveCard(card)?.alternateCost;
  if (!alt) return null;
  return checkGrantCondition(alt.condition, ownerState, card) ? alt : null;
}

// 革命チェンジ:「自分の指定のクリーチャーが攻撃する時、そのクリーチャーと
// 手札にあるこのクリーチャーを入れ替えてもよい」。入れ替えられる手札のカードを返す。
//   revolutionChangeCond: { civs?, race?/races?, minCost?, minPower?, multiColor?, nameContains? }
// 手札の1枚が、その攻撃クリーチャーと入れ替われるか。
// 候補の一覧（revolutionChangeCandidates）と、宣言型プレイの提示（findHandPlays）が
// 同じ条件を見るので、判定はこの1本にまとめてある。
export function revolutionChangeMatches(card, attacker, ownerState) {
  if (!card || !attacker || !ownerState) return false;
  if (!hasKeyword(card, "revolutionChange") || !card.revolutionChangeCond) return false;
  // 入れ替える効果は、そのクリーチャーを構成するカードがすべて手札に戻らない状況では実行されない。
  // G-NEO進化クリーチャーは離れる時に下のカードが身代わりになるので、革命チェンジできない
  // （進化元が0枚なら G-NEOクリーチャー扱いで、この制限はかからない）
  if (isGNeoEvolution(attacker)) return false;
  const cond = card.revolutionChangeCond;
  if (cond.civs?.length && !cond.civs.some(cv => getCardCivs(attacker).includes(cv))) return false;
  if (cond.races ? !cond.races.some(r => attacker.race?.includes(r))
                 : cond.race && !attacker.race?.includes(cond.race)) return false;
  if (cond.minCost && !(attacker.cost >= cond.minCost)) return false;
  if (cond.minPower && !(getEffectivePower(attacker, ownerState, ownerState.battle) >= cond.minPower)) return false;
  if (cond.nameContains && !attacker.name?.includes(cond.nameContains)) return false;
  if (cond.multiColor && !(Array.isArray(attacker.civ) && attacker.civ.length >= 2)) return false;
  return true;
}

// 侵略: 指定の特性を持つ自分のクリーチャーが攻撃する時、手札のこのクリーチャーを
// **その上に重ねて進化**できる。宣言のタイミングは革命チェンジ／D・D・D と同じ。
//
// 条件は2つあり、見るタイミングが違う:
//   invasionCond.filter … 「侵略」を**宣言する**ために攻撃クリーチャーが満たす条件（例: 火のコマンド）
//   evolution            … 実際に**重ねる**ために満たす進化条件
// 宣言した後に先に別の侵略が重なって、攻撃クリーチャーが
//   ・進化条件を満たさなくなった → 重ねられない（キャンセル）
//   ・侵略の条件だけ満たさなくなった → そのまま重ねられる（侵略の条件は宣言に要るだけ）
// なので、この関数は**宣言の可否**だけを見る。重ねられるかは invasionCanStack で見る。
export function invasionMatches(card, attacker, ownerState) {
  if (!card || !attacker || !ownerState) return false;
  if (!hasKeyword(card, "invasion") || !card.invasionCond) return false;
  if (!isCreatureSide(attacker)) return false;
  if (!matchCardFilter(attacker, card.invasionCond.filter)) return false;
  // 宣言の時点で進化条件も満たせないなら、そもそも提示しない
  return invasionCanStack(card, attacker);
}

// 重ねられるか（進化条件）。宣言の後、解決する時にもう一度見る
export function invasionCanStack(card, attacker) {
  if (!card || !attacker) return false;
  const spec = evolutionSpec(card);
  // 進化条件を書いていないカードは、攻撃クリーチャーなら何にでも重ねられる
  if (!spec) return isCreatureSide(attacker);
  // 侵略はバトルゾーンの攻撃クリーチャーに重ねるので、進化元のゾーン指定は見ない
  return isCreatureSide(attacker) && matchCardFilter(attacker, spec.filter);
}

// Jクライム8:「このクリーチャーが攻撃する時、これと自分の墓地にあるコスト8以下の
// ジョーカーズ・クリーチャー1体を入れ替えてもよい」。
// 入れ替えである点は革命チェンジと同じで、違うのは**出どころと行き先が墓地**なことだけ。
// 能力を持つのは入れ替わって出る側ではなく**攻撃クリーチャー**なので、
// spec（jCrime）は攻撃クリーチャーから、候補の card は墓地から来る。
export function jCrimeMatches(spec, card, attacker, ownerState) {
  if (!spec || !card || !attacker || !ownerState) return false;
  // 入れ替える効果は、そのクリーチャーを構成するカードがすべて墓地へ行かない状況では実行されない
  // （G-NEO進化クリーチャーは離れる時に下のカードが身代わりになる。革命チェンジと同じ理由）
  if (isGNeoEvolution(attacker)) return false;
  if (!isCreatureSide(card)) return false;
  return matchCardFilter(card, spec.filter);
}

export function revolutionChangeCandidates(attacker, ownerState) {
  if (!attacker || !ownerState) return [];
  return (ownerState.hand || []).filter(c => revolutionChangeMatches(c, attacker, ownerState));
}

// 「エレメント」= クリーチャー(進化・ツインパクトのクリーチャー面を含む)またはタマシード
export function isElement(card){ return card.type === "creature" || card.type === "evo_creature" || card.type === "tamaseed" || card.type === "field" || (card.type === "twinpact" && card.side !== "spell"); }

// ===========================
// 超魂X (SSX / Super Soul Cross)
// ssx に書いた能力は、そのカードが持つ「通常の能力」（keywords/triggers 等と同じ扱い）。
// SSX 固有のルールは1つだけ:
//   このカードがクリーチャーの「下」に置かれている間、その上のクリーチャーもこの能力を持つ。
// ssx には任意の"能力フィールド"を書ける（keywords/triggers/activated/costReduce/
// condPower/grantKeywords/powerAttacker/poweredBreaker ...）。
// ===========================

// ssx でマージしない「カードの同一性」に関わるフィールド
const IDENTITY_KEYS = new Set(["id","uid","name","cost","power","civ","type","race","effect","ssx","evolutionBase"]);

// 「能力を無視する」で消えるフィールド。
// 名前・コスト・パワー・文明・種族・種別は能力ではないので残り、能力だけが消える。
// ssx（下のカードから伝播する能力）と tempBuff（他のカードから与えられた能力）も、
// 「そのエレメントが持つ能力」なので一緒に消える。
// evolutionBase は能力ではなくカードの構成なので残す（進化クリーチャーであることは変わらない）。
const ABILITY_FIELDS = ["keywords","triggers","activated","ssx","tempBuff",
  "summonFrom","freeCast","replaceLose","replaceLeave","spellAfterCast","staticDeny","grantShieldSTrigger",
  "costReduce","condPower","grantKeywords","grantRace","grantPowerBoost","grantPowerBoostGrave",
  "selfPowerBoostGrave","powerAttacker","poweredBreaker","hyperKeywords","hyperPower",
  "hyperOnAttack","hyperOnTargeted","hyperUnlock","grantSelfSTrigger","oniEnd","ddd","gZero",
  "revolutionChangeCond","invasionCond","jCrime","finalRevolution","alternateCost","reactivePassive","endOfTurnEffect",
  "replaceEnter","replaceShieldAdd","recycle"];

// 「今どの面を見せているか」を解決する単一の窓口。
// このゲームには別の面を見せる仕組みが2つある ―
//   ツインパクト … side:"spell" を指定された時だけ呪文面（spellSide）を被せる
//   サイキック   … awakened が立っている間は覚醒後の面（awakenSide）を被せる
// どちらも「同じ uid のまま、名前・コスト・パワー・種族・能力が入れ替わる」同じ形なので、
// 被せ方はここ1か所にまとめてある。uid と id は同一性なので必ず元のまま残す。
export function cardFace(card, side){
  if(!card) return card;
  let out = card;
  // 覚醒（サイキック・クリーチャー）。裏返しても能力と名前が違う「同一のクリーチャー」
  if(card.awakened && card.awakenSide) out = { ...out, ...card.awakenSide };
  // ツインパクトは面が確定した時だけ差し替える（side を渡さなければクリーチャー面のまま）
  if(side === "spell" && card.spellSide) out = { ...out, ...card.spellSide, side: "spell" };
  return out === card ? card : { ...out, id: card.id, uid: card.uid };
}

// 自身の通常フィールド + 自身のssx + 下に敷かれたカードのssx をマージした「実効カード」。
// 能力の読み出しはほぼすべてこの関数を通るので、「能力を無視されている」間は
// 能力フィールドを落とした形を返すだけで、engine 全体に一度に効く。
// 覚醒後の面への差し替えも、同じ理由でここ（cardFace）を通す。
export function effectiveCard(card){
  if(!card) return card;
  const faced = cardFace(card);
  if(faced.ignoreAbilities){
    const out={...faced};
    for(const k of ABILITY_FIELDS) delete out[k];
    return out;
  }
  const layers=[faced.ssx, ...((faced.evolutionBase||[]).map(u=>u.ssx))].filter(Boolean);
  if(layers.length===0) return faced;
  const out={...faced};
  for(const layer of layers){
    for(const [k,v] of Object.entries(layer)){
      if(IDENTITY_KEYS.has(k)) continue;
      if(Array.isArray(v))            out[k]=[...(Array.isArray(out[k])?out[k]:[]), ...v];
      else if(typeof v==="number")    out[k]=(typeof out[k]==="number"?out[k]:0)+v;
      else if(typeof v==="boolean")   out[k]=out[k]||v;
      else                            out[k]=out[k] ?? v;
    }
  }
  return out;
}

// 表示用: 超魂X由来のキーワード（自身のssx + 下のカードのssx）
export function ssxKeywords(card){
  if(!card||card.ignoreAbilities) return [];
  const out=[...(card.ssx?.keywords || [])];
  for(const under of card.evolutionBase || []) out.push(...(under.ssx?.keywords || []));
  return out;
}
// カードが持つ誘発能力（通常 + 超魂X）
export function getCardTriggers(card){ return effectiveCard(card)?.triggers || []; }
// カードが持つ起動型能力（通常 + 超魂X）
export function getCardActivated(card){ return effectiveCard(card)?.activated || []; }
// 「このクリーチャーが出た時」で始まる能力（cip）を持つか。
// ツインパクトはクリーチャー面の能力を見る（呪文面の triggers は cip ではない）。
export function hasPlayTrigger(card){
  const ec = effectiveCard(card);
  if (!ec) return false;
  return (ec.triggers || []).some(tr =>
    tr.on === "creaturePutBz" && (!tr.target || tr.target === "this"));
}

// 呪文の本体（唱えた時に必ず起きる効果）。triggers の on:"cast" がそれ。
// 誘発型能力ではないので、リゾルバでは kind:"spell" として順序固定で解決する
// （他の誘発と並べて「どれから解決するか」を聞くものではない）。
// ツインパクトを呪文面で唱える時は、呼び出し側が呪文面を渡すこと。
export function spellMainEffect(card){
  return (effectiveCard(card)?.triggers || []).find(tr => tr.on === "cast") || null;
}
// 「このカードが場に出た／置かれた時」の本体。cip は誘発型能力なので
// 通常は fireTrigger("creaturePutBz") が拾うが、クリーチャー以外（城など）は
// その経路を通らないので、自分自身のぶんだけ直接取り出せるようにしてある。
// 「このクリーチャーが出た時」で**始まる**能力。つまり出方の条件が付いていないもの。
// 「召喚によって出た時」「コストを支払って出た時」のように条件で絞った能力は含まない
// （文面が「バトルゾーンに出た時」でも、条件が無ければ含む）。
const PUT_CONDITION_KEYS = ["method", "paid", "manaTapped", "fromZone"];
export function plainPutTriggers(card){
  return selfPutTriggers(card).filter(tr => !PUT_CONDITION_KEYS.some(k => tr[k] != null));
}
export function selfPutTriggers(card){
  return (effectiveCard(card)?.triggers || [])
    .filter(tr => tr.on === "creaturePutBz" && (!tr.target || tr.target === "this"));
}
// カードが持つキーワード判定（通常 + 超魂X + 一時付与）。
// 他カードからの継続付与は computeGrantedKeywords を併用すること。
export function hasKeyword(card, kw){
  const ec=effectiveCard(card);
  // tempBuff も effectiveCard 越しに読む（能力を無視されている間は与えられた能力も消える）
  return !!ec?.keywords?.includes(kw) || !!ec?.tempBuff?.keywords?.includes(kw);
}
// このクリーチャーに含まれるカードの枚数（自身 + 下に敷かれたカード）
export function stackCount(card){ return 1 + (card?.evolutionBase?.length || 0); }

// ブレイク枚数: T/W・ブレイカー、パワード・ブレイカー（パワー6000ごとに1つ）を考慮
export function getBreakCount(card, effPower, extraKeywords = []) {
  const ec = effectiveCard(card);
  const kw = [...(ec.keywords || []), ...(ec.tempBuff?.keywords || []), ...extraKeywords,
              ...((card.hyperMode && ec.hyperKeywords) || [])];
  let n = 1;
  // ワールド・ブレイカー: シールドをすべてブレイクする（何枚でも足りるよう Infinity を返す）
  if (kw.includes("worldBreaker")) return Infinity;
  if (kw.includes("tBreaker")) n = Math.max(n, 3);
  else if (kw.includes("wBreaker")) n = Math.max(n, 2);
  if (ec.poweredBreaker) n = Math.max(n, Math.max(1, Math.floor((effPower || 0) / 6000)));
  return n;
}

// ===========================
// 敗北の置換（「〜でゲームに負ける時、かわりに勝つ」）
// 能力フィールドなので ssx にも書ける。バトルゾーン＋表向きシールドで有効。
//   replaceLose: [{ from: "deckOut", to: "win", label }]
// 置換は必ず例外処理で中止できる形で提示すること（BattleScreen の ReplacementModal）。
// ===========================
export const LOSE_CAUSES = ["deckOut"];

// 置換元の共通の条件判定。replaceLeave / replaceEnter / replaceShieldAdd が同じ語彙を使う。
//   filter      … 出来事の対象になるカードの条件
//   filter.self … 「このカード自身が〜する時」＝置換元自身にだけ効く（エターナル・Ω）
//   who         … 出来事の当事者（対象カードの持ち主）。"self" / "opponent" / "both"（既定）
//   turnOf      … 誰のターンに起きた出来事か。"self" / "opponent" / "both"（既定）
// who / turnOf はどちらも「置換元のカードの持ち主（srcPid）」から見た関係。
function replacementMatches(rule, { card, srcCard, ownerPid, srcPid, activePid }) {
  const isSelf = ownerPid === srcPid;
  const who = rule.who || "both";
  if (who === "self" && !isSelf) return false;
  if (who === "opponent" && isSelf) return false;
  if (activePid) {
    const ownTurn = activePid === srcPid;
    const turnOf = rule.turnOf || "both";
    if (turnOf === "self" && !ownTurn) return false;
    if (turnOf === "opponent" && ownTurn) return false;
  }
  if (rule.filter?.self && srcCard?.uid !== card.uid) return false;
  if (rule.filter && !matchCardFilter(card, rule.filter)) return false;
  return true;
}

// 「自分のクリーチャーが離れる時、かわりに〜する」の置換元を探す。
// 有効なゾーンはバトルゾーン＋表向きシールド（replaceLose と同じ）。
//   replaceLeave: { from?, to:"mana"|"hand"|"shield"|"deck"|"effect", turnOf?, filter?, effects? }
// 探すのは持ち主自身のゾーンだけなので、who は常に「自分」（＝ srcPid は ownerPid と同じ）。
// 置換は §0 のとおり必ず例外処理で中止できる形で提示すること。
export function findLeaveReplacement(ownerState, card, to, { ownerPid, activePid } = {}) {
  if (!ownerState || !card) return null;
  const sources = [...(ownerState.battle || []), ...((ownerState.shields || []).filter(s => s.faceUp))];
  for (const c of sources) {
    const rules = effectiveCard(c).replaceLeave;
    if (!rules) continue;
    for (const rule of (Array.isArray(rules) ? rules : [rules])) {
      // from:"destroy"「破壊される時」= 墓地へ送られる時だけ。書かなければ離れ方を問わない
      if (rule.from === "destroy" && to !== "grave") continue;
      if (!replacementMatches(rule, { card, srcCard: c, ownerPid, srcPid: ownerPid, activePid })) continue;
      return { card: c, rule };
    }
  }
  return null;
}

// 「自分の墓地から呪文を唱えた後、墓地のかわりに山札の下に置く」の置換元を探す。
// replaceLeave と同じ流儀（バトルゾーン＋表向きシールドで有効／必ず例外処理で中止できる形で提示）。
//   spellAfterCast: [{ from:"grave"|"hand"|"any", to:"deckBottom"|…, filter? }]
//   from = その呪文を唱えたゾーン（既定 "any"）、to = 墓地のかわりの行き先
export const SPELL_AFTER_CAST_TO = ["deckBottom", "deckTop", "hand", "mana", "shield"];

// 「〜に置かれる時、かわりに〜に置く」系の置換元を探す共通処理。
// 有効なのはバトルゾーン＋表向きシールド（replaceLeave / spellAfterCast と同じ流儀）。
// 共通のデータ形: { who?, turnOf?, to, filter?, costOver? }
//   who / turnOf / filter … replacementMatches が共通に判定する
//   to      … かわりに置く先
//   costOver… 「あるゾーンのカードの枚数よりコストが大きい」（{zone, filter?, of?}）。
//             of は数えるゾーンの持ち主で、既定は置かれるカードの持ち主（＝カードの「自身の」）
// 置換は §0 のとおり必ず例外処理で中止できる形で提示すること。
function findPlacementReplacement(field, card, ownerPid, states, activePid) {
  if (!card) return null;
  for (const srcPid of ["p1", "p2"]) {
    const st = states?.[srcPid];
    if (!st) continue;
    const sources = [...(st.battle || []), ...((st.shields || []).filter(c => c.faceUp))];
    for (const c of sources) {
      const rule = effectiveCard(c)[field];
      if (!rule) continue;
      if (rule.costOver) {
        const cntSt = states?.[rule.costOver.of === "source" ? srcPid : ownerPid];
        if (!((card.cost || 0) > countCardsInZone(cntSt, rule.costOver))) continue;
      }
      if (!replacementMatches(rule, { card, srcCard: c, ownerPid, srcPid, activePid })) continue;
      return { card: c, sourcePid: srcPid, rule };
    }
  }
  return null;
}

// 出る時の置換（「〜が出る時、かわりに〜に置く」）。
//   replaceEnter: { who?, turnOf?, to, release?, filter?, costOver? }
//   to     … かわりに置く先（"hyper" 既定 / "mana" / "grave" / "hand"）
//   release… "startOfOwnerTurn" なら、次のその持ち主のターンのはじめにそこから出す
export function findEnterReplacement(card, ownerPid, states, activePid) {
  return findPlacementReplacement("replaceEnter", card, ownerPid, states, activePid);
}

// シールドゾーンに置かれる時の置換（「シールドゾーンにカードを置く時、かわりに墓地に置く」）。
//   replaceShieldAdd: { who?, turnOf?, to, filter? }
//   to … かわりに置く先（"grave" 既定 / "hand" / "mana" / "deck"）
export function findShieldAddReplacement(card, ownerPid, states, activePid) {
  return findPlacementReplacement("replaceShieldAdd", card, ownerPid, states, activePid);
}

// ===========================
// 期限付きのプレイヤー制限（restrictions）
// ===========================
// 「〜できない」系はどれも「縛られる側のプレイヤー状態に積み、その側のターンが終わると切れる」
// という同じ形なので、1つの配列にまとめてある。
//   restrictions: [{ kind, filter?, label?, mode?, max? }]
//     kind:"spell"       … 呪文を唱えられない            （効果 denySpell）
//     kind:"attackBlock" … 攻撃／ブロックできない        （効果 denyAttackBlock。mode: "both"(既定)/"attack"/"block"）
//     kind:"actionLimit" … 各ターンに max 回しか攻撃／ブロックできない（効果 limitAttackBlock）
// 期限はどれも同じ（縛られた側のターンが終わる＝使った側の「次の自分のターンのはじめ」）なので、
// advanceToNextTurn で restrictions を空にするだけで全部まとめて切れる。
export function addRestriction(state, rule) {
  return { ...state, restrictions: [...(state.restrictions || []), rule] };
}
const restrictionsOf = (ownerState, kind) => (ownerState?.restrictions || []).filter(r => r.kind === kind);
const MODE_LABEL = { attack: "攻撃", block: "ブロック", both: "攻撃もブロックも" };

// ===========================
// 常在型のプレイ制限（staticDeny）
// ===========================
// カード直下の staticDeny は、そのカードの持ち主から見た**相手**のプレイを止める。
//   staticDeny: { type, filter?, label?, maxPerTurn?, condition? }   （複数なら配列）
//     type        … cantCastSpell / cantPutCreature / cantPutCreatureFromNonHand
//     maxPerTurn  … 書かなければ全面禁止。1 なら「各ターン1回しか〜できない」
//     condition   … そのカード自身を見る条件（checkGrantCondition。例「これが進化クリーチャーなら」）
// 超魂Xで与えられたぶんも拾うので、読み出しは必ず effectiveCard を通す。
const staticDenyRules = card => {
  const d = effectiveCard(card)?.staticDeny;
  return !d ? [] : Array.isArray(d) ? d : [d];
};
// その種類の制限にかかっているか。かかっていれば {card, rule} を返す。
//   state  … 制限をかける側（staticDeny を持つカードの持ち主）の状態
//   done   … 縛られる側がこのターンすでに行った回数（maxPerTurn の判定に使う）
//   accept … 回数以外の個別条件（出所を見る cantPutCreatureFromNonHand 用）
function staticDenyHit(state, type, done, accept, matchCard) {
  const sources = [...(state?.battle || []), ...((state?.shields || []).filter(s => s.faceUp))];
  for (const c of sources) {
    for (const d of staticDenyRules(c)) {
      if (d.type !== type) continue;
      if (accept && !accept(d)) continue;
      if (d.condition && !checkGrantCondition(d.condition, state, c)) continue;
      if (matchCard && d.filter && !matchCard(d.filter)) continue;
      // maxPerTurn があれば「その回数までは通す」。無ければ全面禁止
      if (d.maxPerTurn != null && done < d.maxPerTurn) continue;
      return { card: c, rule: d };
    }
  }
  return null;
}
const denyLabel = (hit, fallback) => hit.rule.label
  || (hit.rule.maxPerTurn != null ? `「${hit.card.name}」により各ターン${hit.rule.maxPerTurn}回しか${fallback}` : `「${hit.card.name}」により${fallback}`);

// 呪文を唱えられない（ラフルル・ラブ等）。
// 2通りある。どちらも「唱えようとする側」から見て理由を1つ返す（唱えられるなら null）。
//   - 期限付き: restrictions の kind:"spell"（効果 denySpell が積む）
//   - 常在型  : 相手のバトルゾーン／表向きシールドの staticDeny:{ type:"cantCastSpell", … }
// ツインパクトは面が確定して初めて呪文になるので、判定は side:"spell" か type:"spell" の時だけ。
export function spellDenyReason(card, ownerState, otherState) {
  if (!card) return null;
  if (!(card.side === "spell" || card.type === "spell")) return null;
  for (const d of restrictionsOf(ownerState, "spell")) {
    if (d.filter && !matchCardFilter(card, d.filter)) continue;
    return d.label || "相手の効果により呪文を唱えられない";
  }
  const hit = staticDenyHit(otherState, "cantCastSpell", ownerState?.spellsCastThisTurn || 0,
    null, f => matchCardFilter(card, f));
  return hit ? denyLabel(hit, "呪文を唱えられない") : null;
}

// クリーチャーをバトルゾーンに出せない理由（出せるなら null）。
// 判定対象は「出るクリーチャー自身の出所(fromZone)」だけ。進化元のゾーンは一切見ない
// （進化元はバトルゾーンに出たことにならないため）。
export function creaturePutDenyReason(ownerState, otherState, fromZone = "hand", card = null) {
  const done = ownerState?.creaturesPutThisTurn || 0;
  const m = card ? f => matchCardFilter(card, f) : null;
  return (staticDenyHit(otherState, "cantPutCreature", done, null, m)
    // 「手札以外からバトルゾーンに出せない」は手札から出す場合には効かない
    || staticDenyHit(otherState, "cantPutCreatureFromNonHand", done, () => fromZone !== "hand", m));
}
export const creaturePutDenyLabel = hit => denyLabel(hit, "クリーチャーを出せない");
// 攻撃／ブロックができない理由（できるなら null）。mode: "attack" / "block"。
// 「攻撃もブロックもできない」と「各ターンに一度しか〜できない」は、呼ぶ側から見れば
// 「今このクリーチャーで攻撃（ブロック）できるか」という同じ問いなので1本にまとめてある。
export function attackBlockReason(card, ownerState, mode = "attack") {
  if (!card) return null;
  for (const d of restrictionsOf(ownerState, "attackBlock")) {
    if ((d.mode || "both") !== "both" && d.mode !== mode) continue;
    if (d.filter && !matchCardFilter(card, d.filter)) continue;
    return d.label || `相手の効果により${MODE_LABEL[mode]}できない`;
  }
  // 回数制限は「クリーチャーで攻撃もブロックも」の合算。このターン何回行動したかで見る
  const done = ownerState?.attackBlockThisTurn || 0;
  for (const d of restrictionsOf(ownerState, "actionLimit")) {
    const max = d.max ?? 1;
    if (done >= max) return d.label || `各ターン${max}回しか攻撃・ブロックできない`;
  }
  return null;
}

export function findSpellAfterCast(ownerState, card, fromZone = "hand") {
  return findSpellAfterCastAll(ownerState, card, fromZone)[0] || null;
}

// 唱え終えた呪文の行き先を置換するものを**すべて**集める。
// 同じイベントを置換する効果が複数あるとき、DMでは影響を受ける側が**1つだけ選んで適用**し、
// 選ばなかったものは起きない。だから最初の1つで打ち切らずに全部返し、選ばせる。
export function findSpellAfterCastAll(ownerState, card, fromZone = "hand") {
  if (!ownerState || !card) return [];
  const out = [];
  const sources = [...(ownerState.battle || []), ...((ownerState.shields || []).filter(s => s.faceUp))];
  for (const c of sources) {
    const rules = effectiveCard(c).spellAfterCast;
    if (!rules) continue;
    for (const rule of (Array.isArray(rules) ? rules : [rules])) {
      if (rule.from && rule.from !== "any" && rule.from !== fromZone) continue;
      if (rule.filter && !matchCardFilter(card, rule.filter)) continue;
      out.push({ card: c, rule });
    }
  }
  return out;
}

export function findLoseReplacement(ownerState, cause) {
  if (!ownerState) return null;
  const sources = [...(ownerState.battle || []), ...((ownerState.shields || []).filter(s => s.faceUp))];
  for (const c of sources) {
    for (const rule of effectiveCard(c).replaceLose || []) {
      if ((rule.from || "deckOut") === cause) return { card: c, rule };
    }
  }
  return null;
}

// ===========================
// 進化（進化元のゾーンと枚数）
// 通常の進化はバトルゾーンのクリーチャー1体を進化元にするが、墓地進化 / マナ進化 /
// 墓地進化GV(3体) / 超無限墓地進化(1体以上) のように、ゾーンと枚数が変わるものがある。
//   evolution: { zone:"bz"|"grave"|"mana", count:N | min:N, neo:true|"g", filter:{…} }
// 進化元は「バトルゾーンに出た」ことにならない（battle を経由せず evolutionBase に直接積む）。
//
// NEO進化（neo:true）は「重ねてもよい」＝進化するかしないかが任意。重ねなければ通常の
// クリーチャー（NEOクリーチャー）、重ねれば進化クリーチャー（NEO進化クリーチャー）として扱う。
// そのため type は "creature" のままで、「進化ではないクリーチャー」を指す効果には当たる
// （ドラゴンズ・サインの「進化でないドラゴンを出す」で NEO を出し、出す時に重ねられる）。
// G-NEO進化（neo:"g"）は上記に加えて「離れる時、かわりに下のカードすべてが離れる」。
// ===========================
export const EVOLUTION_ZONES = ["bz", "grave", "mana"];

// evolution を正規化。zone 既定 "bz" / count 既定 1 / min を書くと「min枚以上、上限なし」
export function evolutionSpec(card) {
  const e = card?.evolution;
  if (!e) return null;
  const zone = EVOLUTION_ZONES.includes(e.zone) ? e.zone : "bz";
  const min = typeof e.min === "number" ? e.min : null;
  const neo = e.neo === "g" ? "g" : e.neo ? true : null;
  return { zone, min, neo, count: min != null ? null : (e.count ?? 1), filter: e.filter || null };
}

// 進化の呼び名（UI表示用）
export function evolutionLabel(spec) {
  if (!spec) return "進化";
  if (spec.neo === "g") return "G-NEO進化";
  if (spec.neo) return "NEO進化";
  const base = spec.zone === "grave" ? "墓地進化" : spec.zone === "mana" ? "マナ進化" : "進化";
  if (spec.min != null) return `超無限${base}`;
  if (spec.count >= 3) return `${base}GV`;
  return base;
}

// 「いまこのカードは進化クリーチャーか」。
// NEO は下にカードがある間だけ進化クリーチャーとして扱われるので、カードの型ではなく
// 盤面のカード（evolutionBase を持つ実体）を渡すこと。
// 手札や山札のカードもここを通す（下にカードが無いので NEO は偽＝「進化でない」）。
export function isEvolutionNow(card) {
  if (!card) return false;
  // 重なりが崩れて一番上になったカードは、下にカードが残っていても進化クリーチャーではない
  if (card.unstacked) return false;
  if (card.type === "evo_creature") return true;
  return !!(evolutionSpec(card) && card.evolutionBase?.length);
}

// G-NEO進化クリーチャーか（＝除去耐性が働くか）。
// 進化元が0枚なら「G-NEOクリーチャー」であって G-NEO進化クリーチャーではないので耐性は出ない。
export function isGNeoEvolution(card) {
  return evolutionSpec(card)?.neo === "g" && (card?.evolutionBase?.length || 0) > 0;
}

// 召喚酔いしているか。
// summonedThisTurn は「このターンにバトルゾーンへ出た」という事実だけを記録し、
// 進化かどうかの判定はここ（読み出し時）で行う。こうすると NEO進化クリーチャーの進化元が
// 効果で剥がされて0枚になった時に、召喚酔いが復活するという裁定が自然に出る。
// マッハファイターは召喚酔いしていても攻撃できる（ただしクリーチャーしか攻撃できない → §7.15）
// ので、ここでは酔っていない扱いにする。
export function isSummoningSick(card, ownerState, battleZone) {
  if (!card?.summonedThisTurn) return false;
  if (isEvolutionNow(card)) return false;
  const kws = [...(effectiveCard(card).keywords || []), ...ssxKeywords(card),
    ...computeGrantedKeywords(card, battleZone || ownerState?.battle || [], ownerState)];
  return !kws.includes("speedAttacker") && !kws.includes("machFighter");
}

// 進化元の候補。マナゾーンはタップ状態を問わない。進化元は常にクリーチャー限定。
// ツインパクトはクリーチャー側を参照されるので進化元にできる（isCreatureSide）。
export function evolutionCandidates(card, ownerState) {
  const spec = evolutionSpec(card);
  if (!spec || !ownerState) return [];
  const list = spec.zone === "grave" ? ownerState.grave : spec.zone === "mana" ? ownerState.mana : ownerState.battle;
  return (list || []).filter(c => isCreatureSide(c) && matchCardFilter(c, spec.filter));
}

// 進化元に必要な枚数（min 指定なら最低枚数）
export function evolutionNeeded(spec) { return spec ? (spec.min != null ? spec.min : spec.count) : 0; }

// 選ばれた進化元を、そのゾーンから取り除いて「下に敷くカード列」にする。
// 進化元は「バトルゾーンに出た」ことにならないので、battle を経由せず evolutionBase に直接積む。
// 選択順がそのまま重ねる順。進化元がさらに進化元を持っていたら、それも一緒に下へ移る。
// 戻り値の state は取り除いた後のプレイヤー状態（元の state は変更しない）。
export function stackEvolutionBases(state, spec, baseUids) {
  const uids = Array.isArray(baseUids) ? baseUids : baseUids ? [baseUids] : [];
  if (!uids.length) return { state, bases: undefined };
  const key = spec?.zone === "grave" ? "grave" : spec?.zone === "mana" ? "mana" : "battle";
  const picked = uids.map(uid => (state[key] || []).find(c => c.uid === uid)).filter(Boolean);
  if (!picked.length) return { state, bases: undefined };
  const used = new Set(picked.map(c => c.uid));
  // 下に敷かれたカードはタップ状態や表裏を持たず、自分の下にカードも持たない
  // （マナ進化はタップ済みでも進化元にできる）
  const bases = picked.flatMap(b => [b, ...(b.evolutionBase || [])])
    .map(c => { const m = { ...c, tapped: false, faceUp: false }; delete m.evolutionBase; return m; });
  return { state: { ...state, [key]: state[key].filter(c => !used.has(c.uid)) }, bases };
}

// 「このクリーチャーは離れない」のように、そのクリーチャーに付与された保護は、
// 上にカードが重なっても同じクリーチャーのものとして続く（進化しても引き継がれる）。
// 下に敷かれたカードの tempBuff は effectiveCard が上へ伝えない（伝わるのは ssx だけ）ので、
// 重ねる時にここで持ち上げる。期限（expires）は一番長いもの＝ownTurnStart を優先する。
const CARRIED_UP_KEYWORDS = ["cantLeave"];
export function carryUpBaseBuffs(card, bases) {
  const carried = [...new Set((bases || []).flatMap(b =>
    (b.tempBuff?.keywords || []).filter(k => CARRIED_UP_KEYWORDS.includes(k))))];
  if (!carried.length) return card;
  const prev = card.tempBuff || {};
  const expires = (bases || []).some(b => b.tempBuff?.expires === "ownTurnStart")
    ? "ownTurnStart" : (prev.expires || "endOfTurn");
  return { ...card, tempBuff: { ...prev, expires,
    keywords: [...new Set([...(prev.keywords || []), ...carried])] } };
}

// 進化元が足りているか（＝そのカードを出せるか）。
// NEO は重ねなくても出せるので、進化元の有無に関わらず true。
export function canEvolve(card, ownerState) {
  const spec = evolutionSpec(card);
  if (!spec) return true;
  if (spec.neo) return true;
  return evolutionCandidates(card, ownerState).length >= evolutionNeeded(spec);
}

// 今このカードを進化させるとき、重ねられる進化元の最大枚数。
// count 指定はちょうどその枚数（足りなければ進化自体できないので0）、min 指定は候補すべて。
// 「進化元1体につきコスト-1」の軽減を、進化元を選ぶ前に見積もるのに使う。
export function maxEvolutionBases(card, ownerState) {
  const spec = evolutionSpec(card);
  if (!spec) return 0;
  const n = evolutionCandidates(card, ownerState).length;
  if (spec.min != null) return n >= spec.min ? n : 0;
  return n >= spec.count ? spec.count : 0;
}

// ===========================
// 召喚元ゾーンの拡張（墓地・マナゾーンからの召喚）
// 通常、クリーチャーは手札からしか召喚できない。summonFrom / turnSummonFrom はその許可を追加する。
// 「召喚」なので コストは通常どおり支払い、召喚酔いも付き、creaturePutBz(method:"summon") が誘発する。
//   - summonFrom     : 継続能力。バトルゾーン＋表向きシールドで有効（ssx にも書ける＝下のカードから伝播）
//   - turnSummonFrom : そのターン限りの許可（効果 grantSummonFrom が積み、ターン終了時に消える）
// ===========================
export const SUMMON_ZONES = ["grave", "mana"];

// バトルゾーン＋表向きシールドのカードが配る「許可」を集める共通処理。
// summonFrom（墓地・マナから召喚してよい）と freeCast（コストを支払わずに実行してよい）は
// 集め方も絞り方も同じなので1本にまとめる。
//   timing     … "ownTurn"(既定) / "any"。isOwnTurn=false なら "any" のものだけ
//   condition  … 「〜であれば」。継続能力なので相手の盤面は見られない（who:"self" 相当）
//   maxPerTurn … 「そのターンに◯回まで」。回数は key で数える（→ *PermissionFor の usedCounts）
//   key        … `${uid}#<tag><i>`。カード1枚ごとに別勘定になる（同名2枚はそれぞれ使える）
// accept: 許可そのものの妥当性（summonFrom の zone など）。extra: そのターン限りの許可を持つ状態のキー
function collectPermissions(ownerState, isOwnTurn, field, tag, { accept, extra } = {}) {
  if (!ownerState) return [];
  const out = [];
  const add = (perm, key, granter) => {
    if (!perm || typeof perm !== "object") return;
    if ((perm.timing || "ownTurn") === "ownTurn" && !isOwnTurn) return;
    if (accept && !accept(perm)) return;
    if (perm.condition && !checkGrantCondition(perm.condition, ownerState, granter)) return;
    out.push({ ...perm, key });
  };
  const fromCard = c => {
    const v = effectiveCard(c)[field];
    if (!v) return;
    (Array.isArray(v) ? v : [v]).forEach((p, i) => add(p, `${c.uid}#${tag}${i}`, c));
  };
  for (const c of ownerState.battle || []) fromCard(c);
  for (const c of ownerState.shields || []) if (c.faceUp) fromCard(c);
  if (extra) (ownerState[extra] || []).forEach((p, i) => add(p, `turn#${tag}${i}`, null));
  return out;
}

// maxPerTurn の残り枠があるか。summonFrom と freeCast で共通
const permHasRoom = (p, usedCounts) => p.maxPerTurn == null || (usedCounts[p.key] || 0) < p.maxPerTurn;

// 今この瞬間に有効な召喚許可を集める。
export function collectSummonPermissions(ownerState, isOwnTurn) {
  return collectPermissions(ownerState, isOwnTurn, "summonFrom", "sf", {
    accept: p => !!p.zone && SUMMON_ZONES.includes(p.zone), extra: "turnSummonFrom" });
}

// card（zone にあるカード）を召喚できる許可を1つ返す。無ければ null。
// usedCounts: { [perm.key]: そのターンに使った回数 }
export function summonPermissionFor(card, zone, perms, usedCounts = {}) {
  if (!card || !isCreatureSide(card)) return null;   // ツインパクトはクリーチャー側で召喚できる
  return (perms || []).find(p =>
    p.zone === zone && permHasRoom(p, usedCounts) && matchCardFilter(card, p.filter)
  ) || null;
}

// リサイクル: この呪文を自分の墓地から、指定のコストを支払って唱えてもよい。
//   recycle: { cost, civs }
// 「こうして唱えた後、墓地のかわりに山札の下に置く」はリサイクルの定義に含まれる挙動なので、
// データには書かず engine 側（handlePlayCard → afterCast）で付ける。
export function recycleSpecFor(card) {
  if (!card || card.type !== "spell") return null;   // ツインパクトの呪文面は未対応
  const spec = effectiveCard(card).recycle;
  return spec && typeof spec.cost === "number" ? spec : null;
}

// シビルカウント: 自分の指定文明の「クリーチャーまたはタマシード」の数
// （バトルゾーン＋シールドゾーンの表向きカードを数える。種別非依存で faceUp を見る）
export function civicCount(state, civ){
  if(!state) return 0;
  const match = c => isElement(c) && getCardCivs(c).includes(civ);
  const inBattle = (state.battle || []).filter(match).length;
  const inShield = (state.shields || []).filter(c => c.faceUp && match(c)).length;
  return inBattle + inShield;
}

// ===========================
// シールドの数を見る条件（革命n / 鬼エンド）
// ===========================
// 「自分のシールドが2つ以下なら」(革命2)、「シールドが1つもないプレイヤーがいて」(鬼エンド) など、
// シールドの枚数を条件にする能力は多いので、1つの条件型にまとめてある。
//   who: "self"(既定) / "opponent" / "any"（どちらかのプレイヤーが満たせば成立）
//   min / max: 枚数の下限・上限（両方書けば範囲）
// who:"self" なら相手の盤面が要らないので、パワー強化や grantKeywords のような
// 継続能力からも使える（革命0がこれを踏む）。
export function shieldCountMatches(spec, ownerState, otherState){
  const inRange = state => {
    const n = (state?.shields || []).length;
    if(spec.min != null && n < spec.min) return false;
    if(spec.max != null && n > spec.max) return false;
    return true;
  };
  const who = spec.who || "self";
  if(who === "self") return inRange(ownerState);
  // 相手を見る場合、盤面を渡されていなければ判定できないので成立させない（安全側）
  if(!otherState) return false;
  if(who === "opponent") return inRange(otherState);
  return inRange(ownerState) || inRange(otherState);   // "any"
}

// 鬼エンド = 「シールドが1つもないプレイヤーがいる」。上の条件の別名。
export function oniEndActive(stateA, stateB){
  return shieldCountMatches({ who: "any", max: 0 }, stateA, stateB);
}

// 自分のマナゾーンが、指定した filter を「それぞれ1枚以上」満たすか。
// 「マナゾーンに闇と火文明があれば」= [{civ:"darkness"},{civ:"fire"}]。
// ツインパクトはマナゾーンで両面の文明を持つので、civ の判定だけ getManaCivs を通す。
export function manaHasAll(state, filters){
  if(!filters?.length) return true;
  const mana = state?.mana || [];
  return filters.every(f => mana.some(c => {
    const wanted = f.civ == null ? null : (Array.isArray(f.civ) ? f.civ : [f.civ]);
    if(wanted && !wanted.some(x => getManaCivs(c).includes(x))) return false;
    // civ は上で判定済みなので matchCardFilter には渡さない（getManaCivs と結果が変わるため）
    const rest = Object.fromEntries(Object.entries(f).filter(([k]) => k !== "civ"));
    return matchCardFilter(c, rest);
  }));
}

// ===========================
// 手札からの宣言型プレイ（鬼エンド / D・D・D）
// ===========================
// どちらも「誘発のタイミングで、手札のカードをプレイしてもよい」能力。
// 違いは ①提示の条件 ②コストを払うかどうか の2つだけなので、1つの枠組みにまとめてある。
//   oniEnd … シールドが1つもないプレイヤーがいる＋マナ条件。コストは払わない
//   ddd    … 指定のコストを支払う（[自然(2)] のような部分コスト）
export const HAND_PLAY_KINDS = ["oniEnd", "ddd", "attackChance", "ninjaStrike", "revolutionChange", "invasion", "jCrime"];
// 攻撃クリーチャーと入れ替える／その上に重ねる能力。契機は「自分のクリーチャーが攻撃する時」で固定
const ATTACK_SWAP_KINDS = ["revolutionChange", "invasion", "jCrime"];
// 能力の中身が入っているフィールド名。既定は kind と同じ名前
const HAND_PLAY_SPEC_FIELD = { revolutionChange: "revolutionChangeCond", invasion: "invasionCond" };
// 候補を探すゾーン。既定は手札で、Jクライムだけ墓地のクリーチャーと入れ替える
const HAND_PLAY_ZONE = { jCrime: "grave" };
export const handPlayZone = kind => HAND_PLAY_ZONE[kind] || "hand";
// sTrigger は誘発で手札を探す能力ではないが、「手札のカードをコストを支払わずにプレイしてよいか
// 聞く」点が同じなので、同じ枠組み（HandPlayModal / playFromHandDeclared）に乗せている。
const HAND_PLAY_LABELS = { oniEnd: "鬼エンド", ddd: "D・D・D", attackChance: "アタック・チャンス", ninjaStrike: "ニンジャ・ストライク", revolutionChange: "革命チェンジ", invasion: "侵略", jCrime: "Jクライム", sTrigger: "S・トリガー" };
export const handPlayLabel = kind => HAND_PLAY_LABELS[kind] || kind;

// 誘発の on / target がこのイベントに合うか（両方の能力で共通）
function handPlayMatchesEvent(spec, event, ev, ownerPid, kind){
  // ニンジャ・ストライクは「攻撃**または**ブロックした時」の2つが契機
  if(kind === "ninjaStrike"){
    if(event !== "attack" && event !== "block") return false;
  }else if(ATTACK_SWAP_KINDS.includes(kind)){
    // 革命チェンジ・侵略・Jクライムは「自分のクリーチャーが攻撃する時」で固定
    // （spec は入れ替え／重ねる条件であって、契機ではない）
    if(event !== "attack") return false;
  }else if((spec.on || "attack") !== event) return false;
  // アタック・チャンスと入れ替え系は「**自分の**クリーチャーが攻撃する時」なので既定が self、
  // ニンジャ・ストライクは「**相手の**クリーチャーが〜した時」なので既定が opponent
  const fixedSelf = kind === "attackChance" || ATTACK_SWAP_KINDS.includes(kind);
  const defaultScope = fixedSelf ? "self" : kind === "ninjaStrike" ? "opponent" : "both";
  const scope = (ATTACK_SWAP_KINDS.includes(kind) ? null : spec.target) || defaultScope;
  if(scope === "self" && ev.sourcePid !== ownerPid) return false;
  if(scope === "opponent" && ev.sourcePid === ownerPid) return false;
  return true;
}

// 能力の中身がどこに書いてあるか。普通はプレイするカード自身が持つが、
// Jクライムだけは**攻撃クリーチャー**が持つ能力で、入れ替える相手を墓地から選ぶ。
// 攻撃クリーチャーはバトルゾーンにいるので、能力を無視されていれば読めない（effectiveCard 越し）
function handPlaySpec(card, kind, ev){
  if(kind === "jCrime") return ev.subjectCard ? effectiveCard(ev.subjectCard).jCrime : null;
  return card[HAND_PLAY_SPEC_FIELD[kind] || kind];
}

// 今プレイを宣言できるカードを返す。
// event/ev は誘発の中身（fireTrigger と同じ形）。ownerPid はこのゾーンの持ち主。
// 戻り値は [{ card, kind, cost, fromZone }]。cost があれば支払いが要る。
export function findHandPlays(state, otherState, event, ev = {}, ownerPid){
  const out = [];
  for(const kind of HAND_PLAY_KINDS){
    const fromZone = handPlayZone(kind);
    for(const card of state?.[fromZone] || []){
      const spec = handPlaySpec(card, kind, ev);
      if(!spec || !handPlayMatchesEvent(spec, event, ev, ownerPid, kind)) continue;
      // 呪文を唱えられない状態なら呪文は提示しない（ラフルル・ラブ等）
      if(spellDenyReason(card, state, otherState)) continue;
      // クリーチャーを出せない状態なら、クリーチャーも提示しない。
      // 革命チェンジ／侵略／Jクライムも「このクリーチャーを出す」ので同じく止まる
      if(isCreatureSide(card) && creaturePutDenyReason(state, otherState, fromZone, card)) continue;
      if(kind === "oniEnd"){
        // 鬼エンド: シールドが1つもないプレイヤーがいて、マナ条件も満たすこと
        if(!oniEndActive(state, otherState)) continue;
        if(!manaHasAll(state, spec.manaHas)) continue;
        out.push({ card, kind, cost: null, fromZone });
      }else if(kind === "ninjaStrike"){
        // ニンジャ・ストライクN（X）: 自分のマナゾーンにカードがN枚以上で、X文明があること。
        // マナはタップしない（支払いではなく条件）。
        // 「その攻撃中に『ニンジャ・ストライク』能力を使っていなかった場合」は
        // 盤面ではなく進行の状態なので、呼び出し側から ev.ninjaUsed で渡してもらう
        if(ev.ninjaUsed) continue;
        const mana = state?.mana || [];
        if(mana.length < (spec.count ?? 0)) continue;
        if(spec.civ && !mana.some(m => getManaCivs(m).includes(spec.civ))) continue;
        out.push({ card, kind, cost: null, fromZone });
      }else if(kind === "invasion"){
        // 侵略: 攻撃クリーチャーに重ねられること。コストは支払わない。
        // 同じ攻撃で複数の侵略を**まとめて宣言**でき、重ねる順はリゾルバが選ばせる
        if(!invasionMatches(card, ev.subjectCard, state)) continue;
        out.push({ card, kind, cost: null, fromZone });
      }else if(kind === "revolutionChange"){
        // 革命チェンジ: 攻撃したクリーチャーと入れ替えられること。コストは支払わない。
        // 鬼エンドなどと同じ枠組みに乗せてあるので、同じ攻撃で一緒に宣言できる
        if(!revolutionChangeMatches(card, ev.subjectCard, state)) continue;
        out.push({ card, kind, cost: null, fromZone });
      }else if(kind === "jCrime"){
        // Jクライム: 攻撃クリーチャーと、墓地のこのカードを入れ替える。コストは支払わない
        if(!jCrimeMatches(spec, card, ev.subjectCard, state)) continue;
        out.push({ card, kind, cost: null, fromZone });
      }else if(kind === "attackChance"){
        // アタック・チャンス:「自分の指定のクリーチャーが攻撃する時」。
        // filter は攻撃したクリーチャー（ev.subjectCard）に掛かる。コストは支払わない
        if(!ev.subjectCard) continue;
        if(spec.filter && !matchCardFilter(ev.subjectCard, spec.filter)) continue;
        out.push({ card, kind, cost: null, fromZone });
      }else{
        // D・D・D: 指定コストを払えること（払えないなら提示しない）
        const cost = spec.cost;
        if(!cost) continue;
        const asCard = { ...card, cost: cost.cost, civ: cost.civs || card.civ };
        if(!canPayCost(state?.mana || [], asCard, state).ok) continue;
        out.push({ card, kind, cost, fromZone });
      }
    }
  }
  return out;
}

// 鬼エンドだけを返す旧API（テストと互換のため残す）
export function findOniEndPlays(state, otherState, event, ev = {}, ownerPid){
  return findHandPlays(state, otherState, event, ev, ownerPid)
    .filter(x => x.kind === "oniEnd").map(x => x.card);
}

// ゾーンの枚数を見る条件。「自分のマナゾーンにドラゴン・カードが4枚以上あれば」など。
// 数えるのは countCardsInZone（amountPer と同じ関数）なので、zone / filter の語彙もそこと同じ。
export function cardCountMatches(spec, ownerState, otherState, opts){
  const inRange = state => {
    const n = countCardsInZone(state, spec, opts);
    if(spec.min != null && n < spec.min) return false;
    if(spec.max != null && n > spec.max) return false;
    return true;
  };
  const who = spec.who || "self";
  if(who === "self") return inRange(ownerState);
  // 相手を見る場合、盤面を渡されていなければ判定できないので成立させない（安全側）
  if(!otherState) return false;
  if(who === "opponent") return inRange(otherState);
  return inRange(ownerState) || inRange(otherState);   // "any"
}

// このターンにブレイクされたシールドの枚数を見る条件。
// 「このターンに2つ以上自分のシールドがブレイクされていなければ」= {who:"self", max:1}
function shieldsBrokenMatches(spec, ownerState, otherState){
  const inRange = state => {
    const n = state?.shieldsBrokenThisTurn || 0;
    if(spec.min != null && n < spec.min) return false;
    if(spec.max != null && n > spec.max) return false;
    return true;
  };
  const who = spec.who || "self";
  if(who === "self") return inRange(ownerState);
  if(!otherState) return false;
  if(who === "opponent") return inRange(otherState);
  return inRange(ownerState) || inRange(otherState);
}

// grant規則やパワー強化に付く condition の評価。
// otherState は「相手の盤面も見る条件」専用。渡せる呼び出し元だけが渡す
// （triggers / activated だけが渡している。validator が書ける場所を制限する）。
// opts は「プレイ時にしか決まらない値」専用で、いま渡しているのは getEffectiveCost だけ
// （cardCount の zone:"evolutionBase"。validator が costReduce.condition の中だけに制限する）。
export function checkGrantCondition(cond, ownerState, card, otherState, opts){
  if(!cond) return true;
  if(cond.type === "civicCount") return civicCount(ownerState, cond.civ) >= cond.count;
  if(cond.type === "stackCount") return stackCount(card) >= cond.count;
  // manaHas: 「自分のマナゾーンに光、水、自然の各文明があれば」。鬼エンドと同じ読み方
  // （filters の各条件を1枚以上満たすこと）で、評価も同じ manaHasAll を使う
  if(cond.type === "manaHas") return manaHasAll(ownerState, cond.filters);
  // graveCountAtLeast: 「自分の墓地にカードがN枚以上あれば」（alternateCost が使う古い綴り）
  if(cond.type === "graveCountAtLeast") return (ownerState?.grave?.length || 0) >= (cond.amount ?? 0);
  // 「これが進化クリーチャーなら」。NEO進化は下にカードがある間だけ進化クリーチャー
  if(cond.type === "isEvolution") return isEvolutionNow(card) === (cond.value !== false);
  if(cond.type === "shieldCount") return shieldCountMatches(cond, ownerState, otherState);
  if(cond.type === "cardCount") return cardCountMatches(cond, ownerState, otherState, opts);
  if(cond.type === "shieldsBroken") return shieldsBrokenMatches(cond, ownerState, otherState);
  // 鬼エンド: シールドが1つもないプレイヤーがいる。shieldCount の別名
  if(cond.type === "oniEnd") return shieldCountMatches({ who: "any", max: 0 }, ownerState, otherState);
  if(cond.flag) return !!ownerState?.[cond.flag];
  return true;
}

// 表示用のパワー。所有者の盤面が要る継続能力（condPower / grantPowerBoost）までは見ない、
// 「カード自身から分かるぶん」だけの値。カードUIはどこもこの形で出していたので1箇所にまとめた。
// powerPlus:true のカードは「5000+」のように末尾に + を付ける（数値そのものは変えない）。
export function displayPower(card) {
  if (!card) return "";
  const ec = effectiveCard(card);
  // ec は cardFace を通っているので、覚醒していれば覚醒後の面のパワーになっている
  const base = (card.hyperMode && ec.hyperPower != null) ? ec.hyperPower : (ec.power || 0);
  return `${base + (ec.tempBuff?.power || 0)}${ec.powerPlus ? "+" : ""}`;
}

export function getEffectivePower(card, ownerState, allOwnBattle, opts = {}) {
  const ec = effectiveCard(card);
  // ec は cardFace を通っているので、覚醒していれば覚醒後の面のパワーになっている
  let power = (card.hyperMode && ec.hyperPower != null) ? ec.hyperPower : (ec.power || 0);
  power += ec.tempBuff?.power || 0;
  // パワーアタッカー+N（攻撃中のみ）
  if (opts.attacking && ec.powerAttacker) power += ec.powerAttacker;
  if (ec.selfPowerBoostGrave) {
    const { civFilter, perCard } = ec.selfPowerBoostGrave;
    const count = (ownerState.grave || []).filter(c => getCardCivs(c).includes(civFilter)).length;
    power += count * perCard;
  }
  // 自身の条件付きパワー強化（例: シビルカウント5で +10000 / スタック3枚以上で +N）
  for (const cp of (ec.condPower || [])) {
    if (checkGrantCondition(cp.condition, ownerState, card)) power += cp.amount || 0;
  }
  for (const ally of (allOwnBattle || [])) {
    if (!ally.grantPowerBoost || ally.uid === card.uid) continue;
    const { amount, filter, condition } = ally.grantPowerBoost;
    if (condition && !checkGrantCondition(condition, ownerState, ally)) continue;
    if (filter?.raceContains && !card.race?.includes(filter.raceContains)) continue;
    power += amount;
  }
  for (const ally of (allOwnBattle || [])) {
    if (!ally.grantPowerBoostGrave || ally.uid === card.uid) continue;
    const { civFilter, perCard, filter } = ally.grantPowerBoostGrave;
    if (filter?.raceContains && !card.race?.includes(filter.raceContains)) continue;
    const count = (ownerState.grave || []).filter(c => getCardCivs(c).includes(civFilter)).length;
    power += count * perCard;
  }
  return power;
}

// ownerState を渡すと condition(civicCount等) と表向きシールドの付与源も評価できる。
// 後方互換: battleZone のみでも動作（その場合 condition は battle だけで評価、表向きシールド源は無し）。
// 付与ルールの条件判定。grantKeywords（能力を与える）と grantRace（種族を足す）で共通。
// matchCardFilter とは別に持っているのは、付与元自身との関係（notSelf / self）を見るため。
function grantRuleMatches(rule, { card, evalCard, granter, evalState }) {
  if (rule.condition && !checkGrantCondition(rule.condition, evalState, granter)) return false;
  const f = rule.filter;
  if (!f) return true;
  if (f.raceContains && !evalCard.race?.includes(f.raceContains)) return false;
  if (f.civ && !getCardCivs(card).includes(f.civ)) return false;
  if (f.multiColor && !(Array.isArray(card.civ) && card.civ.length >= 2)) return false;
  if (f.notSelf && granter.uid === card.uid) return false;
  // self:「このクリーチャーに〜を与える」。同名の2体目に配らないよう uid で見る
  if (f.self && granter.uid !== card.uid) return false;
  if (f.nameContains && !card.name?.includes(f.nameContains)) return false;
  if (f.creatureOnly && !isCreatureSide(card)) return false;
  if (f.elementOnly && !isElement(card)) return false;
  return true;
}

// 他のカードから継続的に付与されているものを集める。
// 「能力を与える」（grantKeywords）と「種族を足す」（grantRace）は、与えるものが違うだけで
// 付与源の集め方も条件判定も同じなので、1つのループでまとめて集める。
export function computeGranted(card, battleZone, ownerState) {
  const evalCard = effectiveCard(card);
  const keywords = [...(evalCard.tempBuff?.keywords || []), ...ssxKeywords(card)];
  const races = [];
  const zone = battleZone || ownerState?.battle;
  if (!zone) return { keywords, races };
  const evalState = ownerState || { battle: zone, shields: [] };
  // 付与源: バトルゾーンの全カード＋シールドゾーンの表向きカード（種別非依存で faceUp を見る）
  const granters = [...zone, ...((ownerState?.shields || []).filter(s => s.faceUp))].map(effectiveCard);
  for (const granter of granters) {
    for (const [field, out, key] of [["grantKeywords", keywords, "keyword"], ["grantRace", races, "race"]]) {
      for (const rule of granter[field] || []) {
        if (!grantRuleMatches(rule, { card, evalCard, granter, evalState })) continue;
        if (!out.includes(rule[key])) out.push(rule[key]);
      }
    }
  }
  return { keywords, races };
}
export function computeGrantedKeywords(card, battleZone, ownerState) {
  return computeGranted(card, battleZone, ownerState).keywords;
}
// 「自分の水のクリーチャーはすべて、種族にマジック・コマンドを追加する」（宇宙 タコンチュ）。
// 反映するのは効果の対象選択（filter.raceContains）と表示まで。
// 進化元・革命チェンジ・grantPowerBoost の判定は印刷された種族のまま。
export function computeGrantedRaces(card, battleZone, ownerState) {
  return computeGranted(card, battleZone, ownerState).races;
}

// ===========================
// コストを支払わずにプレイする許可（freeCast）
// 「自分は呪文をコストを支払わずに唱えてもよい」のような継続能力。
// バトルゾーン＋表向きシールドのカードから集める（summonFrom と同じ有効範囲）。
// 「〜してもよい」なので、通常どおりコストを払ってプレイすることも選べる。
//   freeCast: { filter?, timing?: "ownTurn"(既定)|"any", maxPerTurn?, condition? }
// ===========================
export function collectFreeCastPermissions(ownerState, isOwnTurn) {
  return collectPermissions(ownerState, isOwnTurn, "freeCast", "fc");
}

// card をコストを支払わずに実行できる許可を1つ返す。無ければ null。
// usedCounts: { [perm.key]: そのターンに使った回数 }（summonPermissionFor と同じ）
export function freeCastPermissionFor(card, perms, usedCounts = {}) {
  if (!card) return null;
  return (perms || []).find(p => permHasRoom(p, usedCounts) && matchCardFilter(card, p.filter)) || null;
}

// 「相手が自分のクリーチャーを選ぶ時、選ばれない」
// キーワード "unselectable" で表す（カード自身が持つか、grantKeywords で付与される）。
// 自分で自分のカードを選ぶのは妨げないので、呼ぶ側で「選ぶのが相手か」を判定すること。
// また「選ぶ」効果にだけ効く。全体除去のように選ばない効果は防げない。
export function isUnselectableByOpponent(card, ownerState) {
  return hasEffectiveKeyword(card, "unselectable", ownerState);
}

// 「攻撃されない」。ジャストダイバーが与える（相手からの攻撃先に選べなくなる）。
export function isUnattackable(card, ownerState) {
  return hasEffectiveKeyword(card, "unattackable", ownerState);
}

// カード自身のキーワード＋付与されたキーワードをまとめて見る
function hasEffectiveKeyword(card, kw, ownerState) {
  if (!card) return false;
  if (hasKeyword(card, kw)) return true;
  return computeGrantedKeywords(card, ownerState?.battle, ownerState).includes(kw);
}

// ジャストダイバー: 「このクリーチャーが出た時、次の自分のターンのはじめまで、
// このクリーチャーは相手に選ばれず、攻撃されない」。
// 期限つきの付与なので、既存の tempBuff（expires:"ownTurnStart"）に乗せる。
export const JUST_DIVER_BUFF = { keywords: ["unselectable", "unattackable"], expires: "ownTurnStart" };
export function withJustDiver(card) {
  if (!card || !hasKeyword(card, "justDiver")) return card;
  const prev = card.tempBuff || {};
  return { ...card, tempBuff: { ...prev, ...JUST_DIVER_BUFF,
    keywords: [...new Set([...(prev.keywords || []), ...JUST_DIVER_BUFF.keywords])] } };
}

