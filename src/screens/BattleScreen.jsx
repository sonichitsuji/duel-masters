import { useState, useCallback, useEffect, useRef } from "react";
import { initPlayerState, returnPsychicsHome, invasionCanStack, attackBlockReason, tapManaByUids, getEffectivePower, extractFromBattle, computeGrantedKeywords, checkGrantCondition, getCardTriggers, getCardActivated, hasKeyword, getBreakCount, evolutionSpec, findLoseReplacement, findLeaveReplacement, findEnterReplacement, findShieldAddReplacement, findSpellAfterCastAll, recycleSpecFor, spellDenyReason, sTriggerSide, isCreatureSide, isUnselectableByOpponent, isUnattackable, withJustDiver, findHandPlays, handPlayLabel, effectiveCard, creaturePutDenyReason, creaturePutDenyLabel, spellMainEffect, selfPutTriggers, plainPutTriggers, isEvolutionNow, isGNeoEvolution, evolutionCandidates, stackEvolutionBases, carryUpBaseBuffs } from "../gameLogic";
import { executeEffect, matchFilter, getEffectCandidates, stepSelectsCards, shouldStopChain, stepConditionMet, leavingBzCards, enteringBzCards, BZ_LEAVE_DEST } from "../engine/effects";
import { CARD_TYPE_LABELS, ZONE_LABELS } from "../constants";
import { CutIn, HyperModeCutIn } from "../components/CutIn";
import { HandoffScreen } from "./HandoffScreen";
import { EffectStepModal } from "../components/modals/EffectStepModal";
import { TemplateChoiceModal } from "../components/modals/TemplateChoiceModal";
import { TriggerOrderModal } from "../components/modals/TriggerOrderModal";
import { BlockerModal } from "../components/modals/BlockerModal";
import { ActivatedAbilityModal } from "../components/modals/ActivatedAbilityModal";
import { FinalRevolutionModal } from "../components/modals/FinalRevolutionModal";
import { GStrikeModal } from "../components/modals/GStrikeModal";
import { HyperUntapModal, HyperTargetedModal } from "../components/modals/HyperModals";
import { ReplacementModal } from "../components/modals/ReplacementModal";
import { HandPlayModal } from "../components/modals/HandPlayModal";
import { ManaPayModal } from "../components/modals/ManaPayModal";
import { EvolutionSelectModal } from "../components/modals/EvolutionSelectModal";
import { PlayerBoard } from "../components/PlayerBoard";
import { StepIndicator } from "../components/BoardWidgets";

// 誘発の宣言と発生イベントのマッチング
// tr.on: イベント名 / tr.target: "this"(このカード自身) | "self"(自分の) | "opponent"(相手の) | "both"
// tr.filter: 主体カードの条件（効果と同じ filter 語彙）
// プレイの出自は3つの軸で持つ。どれも「書かなければどちらでも誘発する」
//   tr.method     … どうやって出したか      "summon"(召喚) / "cast"(唱えた) / "put"(効果で出した)
//   tr.paid       … コストを支払ったか      true / false
//   tr.manaTapped … マナゾーンのカードを実際にタップしたか  true / false
// paid と manaTapped は別物。コスト0のカードや軽減で0になったカードを普通にプレイすると
// 「コストは支払ったが、マナは1枚もタップしていない」（paid:true / manaTapped:false）になる。
// ev の manaTapped は**枚数**（数値）で持つ。誘発側は真偽値で「タップしたか」だけを見る
// ev: { sourcePid, subjectCard?, method?, paid?, manaTapped?, firstThisTurn? }
const DEFAULT_TRIGGER_SCOPE = {
  creaturePutBz:"this", leave:"this", destroyed:"this", battleDestroy:"this", attack:"this", attackEnd:"this",
  battleWin:"this", battle:"this", break:"this",
  play:"self", castSpell:"self", draw:"self", discard:"self", shieldAdded:"self", shieldLeave:"self",
  startOfTurn:"self", endOfTurn:"self",
};
// このターン何回やったかを数えるイベント → プレイヤー状態のキー。
// staticDeny の maxPerTurn（「相手は各ターン1回しか呪文を唱えられない」等）が読む
const TURN_COUNT_KEY = { castSpell:"spellsCastThisTurn", creaturePutBz:"creaturesPutThisTurn" };
// 主体カードがバトルゾーンに残っている時だけ、その主体自身の能力が誘発するイベント
// （攻撃の終わり: 戦闘で破壊された攻撃クリーチャーの「攻撃の終わりに」は誘発しない）
const SUBJECT_MUST_BE_IN_BZ = new Set(["attackEnd", "battleWin", "battle", "break"]);
// この誘発が「自分自身に起きた出来事」を見るのか、プレイヤーのイベントを見張るのか
function triggerScope(tr, event){ return tr.target || DEFAULT_TRIGGER_SCOPE[event] || "self"; }

// spellAfterCast の行き先の表示名
const SPELL_AFTER_CAST_LABELS={ deckBottom:"山札の下", deckTop:"山札の上", hand:"手札", mana:"マナゾーン", shield:"シールド" };
// replaceEnter（出る時の置換）の行き先の表示名
const ENTER_TO_LABELS={ hyper:"超次元ゾーン", mana:"マナゾーン", grave:"墓地", hand:"手札" };
// replaceShieldAdd（シールドゾーンに置く時の置換）の行き先の表示名
const SHIELD_ADD_TO_LABELS={ grave:"墓地", hand:"手札", mana:"マナゾーン", deck:"山札の下" };
// replaceLeave（離れる時の置換）の行き先の表示名。
// deck は山札の「下」に入るので、上下が分かるように ZONE_LABELS とは別に持つ
const LEAVE_TO_LABELS={ mana:"マナゾーン", hand:"手札", shield:"シールドゾーン", deck:"山札の下" };

// このイベントで「何が起きたカード」たち。1枚のイベントは subjectCard、
// 複数枚まとめて起きるイベント（手札を2枚捨てた等）は subjectCards で持つ。
// どちらの形でも同じ1つの規約で扱えるよう、ここで配列に均す
const eventCards = ev => ev?.subjectCards || (ev?.subjectCard ? [ev.subjectCard] : []);

function matchTrigger(tr, event, watcherPid, watcherCard, ev){
  if(tr.on !== event) return false;
  const scope = triggerScope(tr, event);
  const subjects = eventCards(ev);
  if(scope === "this"){
    // 「このカード自身に起きた時」。複数枚のイベントなら、その中に自分がいれば誘発する
    if(!watcherCard || !subjects.some(c => c.uid === watcherCard.uid)) return false;
  } else if(scope === "self"){
    if(ev.sourcePid !== watcherPid) return false;
  } else if(scope === "opponent"){
    if(ev.sourcePid === watcherPid) return false;
  }
  if(tr.method && ev.method && tr.method !== ev.method) return false;
  // paid:「コストを支払って」／「コストを支払わずに」。S・トリガーや効果で出したものは false、
  // D・D・D や通常のプレイは true。イベント側が持っていない時は絞らない（method と同じ流儀）
  if(tr.paid != null && ev.paid != null && !!tr.paid !== !!ev.paid) return false;
  // manaTapped: ev 側は枚数（数値）。「1枚でもタップしたか」で真偽値と突き合わせる
  if(tr.manaTapped != null && ev.manaTapped != null && !!tr.manaTapped !== (ev.manaTapped > 0)) return false;
  // fromZone: どこから唱えた呪文か。「自分の手札から呪文を唱えた時」用（castSpell）
  if(tr.fromZone && (ev.fromZone || "hand") !== tr.fromZone) return false;
  // turnOf: 誰のターンに起きたイベントか。「相手のターンにこのクリーチャーが出た時」用
  if(tr.turnOf && tr.turnOf !== "both" && ev.activePid){
    const onOwnTurn = ev.activePid === watcherPid;
    if(tr.turnOf === "self" && !onOwnTurn) return false;
    if(tr.turnOf === "opponent" && onOwnTurn) return false;
  }
  if(tr.firstEachTurn && !ev.firstThisTurn) return false;
  // attackTarget: 攻撃先がプレイヤーかクリーチャーか（on:"attack" 専用）。
  // 「クリーチャーが自分を攻撃する時」= target:"opponent" ＋ attackTarget:"player"
  if(tr.attackTarget && ev.attackTarget && tr.attackTarget !== ev.attackTarget) return false;
  // filter は「起きたカード」に掛かる。複数枚のイベントなら1枚でも一致すれば誘発する
  if(tr.filter && subjects.length && !subjects.some(c => matchFilter(c, tr.filter, {}))) return false;
  return true;
}

// 常在型能力（staticDeny）で「クリーチャーを出せない」かを、出す処理に先んじて見る。
// 中身の判定は gameLogic の creaturePutDenyReason（呪文側の spellDenyReason と対になる）。
// 自分の常在型は自分のプレイを止めない（「相手は〜できない」想定）ので、相手側の盤面だけを見る。
function creaturePutDeny(state, targetPid, fromZone, card){
  const other=state?.[targetPid==="p1"?"p2":"p1"];
  const hit=creaturePutDenyReason(state?.[targetPid], other, fromZone, card);
  return hit ? creaturePutDenyLabel(hit) : null;
}

// ===========================
// BATTLE SCREEN
// ===========================
export function BattleScreen({p1DeckIds,p2DeckIds,p1HyperIds,p2HyperIds,cardDb,onBackToMenu}){
  const [p1,setP1]=useState(()=>initPlayerState(p1DeckIds,cardDb,p1HyperIds));
  const [p2,setP2]=useState(()=>initPlayerState(p2DeckIds,cardDb,p2HyperIds));
  const [active,setActive]=useState("p1");
  const [drewThisTurn,setDrewThisTurn]=useState(true);
  const [chargedThisTurn,setChargedThisTurn]=useState(false);
  const [attackingUid,setAttackingUid]=useState(null);
  // 攻撃先を決めてから「攻撃する時」の誘発を解決するので、解決が終わるまで攻撃先を預かる。
  // { intent } … intent は withBlockStep と同じ形（{kind:"creature",targetUid} / {kind:"player"}）
  const [pendingAttack,setPendingAttack]=useState(null);
  // 「待っている誘発を解決しきってから続きを行う」ための待ち行列。
  // ターンの終わり・バトル・ブレイクはどれも「誘発を積んでから、解決しきったところで
  // 続きを行う」同じ形なので、個別の預かり先を並べずにここ1本にまとめてある。
  // （攻撃先 pendingAttack だけは intent というデータを他からも読むので別に持つ）
  const [continuationTick,setContinuationTick]=useState(0);
  // 革命チェンジの確認。攻撃先を決めた後に聞くので、PlayerBoard ではなくここで持つ
  const [logs,setLogs]=useState(["ゲーム開始！P1のターンです。"]);
  const [message,setMessage]=useState("P1: マナチャージorカードをプレイ");
  const [winner,setWinner]=useState(null);
  const [winReason,setWinReason]=useState(null); // "direct" | "deckout" | "exwin"
  const [handoff,setHandoff]=useState(null);
  const [turn,setTurn]=useState(1);
  const [cutin,setCutin]=useState(null);
  const [hyperModeCutIn,setHyperModeCutIn]=useState(null);
  const [usedFinalRevThisTurn,setUsedFinalRevThisTurn]=useState(false);
  const [finalRevModal,setFinalRevModal]=useState(false);
  const [activeSteps,setActiveSteps]=useState(null);
  // 効果の実行前に挟む割り込み（G-NEO の置換 / NEO進化の選択）から、いま解決中のステップを見る
  const activeStepsRef=useRef(null);
  activeStepsRef.current=activeSteps;
  const [pendingEffects,setPendingEffects]=useState([]);
  // 待ち行列の実体は ref。state は描画用の写しでしかない。
  // リゾルバは setTimeout の中から読むので、state（レンダー時の closure に固まる値）だと
  // 「積んだ直後の誘発が見えない」「もう解決したものをもう一度掴む」が起きる。
  // 積む/取り出すを ref に対して同期的に行い、そのうえで state を更新する。
  const pendingRef=useRef([]);
  const setPending=(updater)=>{
    const next=typeof updater==="function"?updater(pendingRef.current):updater;
    pendingRef.current=next;
    setPendingEffects(next);
  };
  // 待ち行列から1件を取り出す（もう無ければ null）。取り出しは同期的なので二重に掴めない
  const takePending=(id)=>{
    const entry=pendingRef.current.find(e=>e.id===id);
    if(!entry) return null;
    setPending(p=>p.filter(e=>e.id!==id));
    return entry;
  };
  // 唱え終えた呪文の行き先の置換（spellAfterCast）を待たせておく列。
  // 置換効果なので「墓地に置こうとする時」＝その呪文を解決しきった時に判定する（総合ルール604.2）。
  const [pendingSpellAfterCast,setPendingSpellAfterCast]=useState([]);
  const pendingAttackRef=useRef(null);
  const continuationsRef=useRef([]);
  // END TURN の二度押し防止（解決待ちの間もボタンは押せるため）
  const endingTurnRef=useRef(false);
  const advanceToNextTurnRef=useRef();
  // 唱えている呪文の後始末。DMでは呪文は「唱え終えた時」に墓地へ置かれるので、
  // 唱えている間はどのゾーンにも置かず、カードの実体をこの列で預かる。
  //   { pid, card, face, fromZone, to, afterId }
  //   card    … 実際に動かす元のカード（ツインパクトなら本体）
  //   face    … 唱えている面（表示と spellAfterCast の filter 判定に使う）
  //   to      … "grave"（既定） / "mana"（チャージャー）
  //   afterId … この pending エントリが解決しきるまで待つ（本体が無ければ null）
  //   afterCast / afterCastSource
  //           … 唱えた効果に付いていた一度きりの行き先の置換と、その出どころのカード（§7.22）
  const spellAfterCastRef=useRef([]);
  const queueSpellAfterCast=(item)=>{
    spellAfterCastRef.current=[...spellAfterCastRef.current,item];
    setPendingSpellAfterCast(spellAfterCastRef.current);
  };
  const queueSpellAfterCastRef=useRef();
  queueSpellAfterCastRef.current=queueSpellAfterCast;
  const [triggerOrderModal,setTriggerOrderModal]=useState(null);
  const [gStrikeModal,setGStrikeModal]=useState(null);
  const [hyperUntapModal,setHyperUntapModal]=useState(null);
  const [hyperTargetedModal,setHyperTargetedModal]=useState(null);
  const [templateChoiceModal,setTemplateChoiceModal]=useState(null);
  // 「このクリーチャーの『出た時』能力を1つ使う」で、候補が2つ以上ある時に選ばせる
  const [cipChoiceModal,setCipChoiceModal]=useState(null);
  const [handPlayModal,setHandPlayModal]=useState(null);
  // 手札宣言プレイのコスト支払い（D・D・D）。PlayerBoard の ManaPayModal は isActive の内側に
  // あって非ターンプレイヤーが使えないので、こちらにもう1つ置く
  const [handPlayPayModal,setHandPlayPayModal]=useState(null);
  // 手札宣言プレイで進化元を選ぶ（NEO進化を含む）。支払いの前に決める
  const [handPlayEvoModal,setHandPlayEvoModal]=useState(null);
  // 2枚以上まとめて宣言した時、どれから解決するかを選ぶ
  // 宣言した順に1枚ずつ解決するための待ち行列。1枚ぶんの解決が終わるたびに次を出す
  // 効果でバトルゾーンを離れるカードに G-NEO の除去耐性があるか聞く。
  // 決めるまで効果の実行を止めるので、選択内容を預かってから advanceStep に渡す
  const [leaveReplaceModal,setLeaveReplaceModal]=useState(null);
  // 効果でバトルゾーンに出るカードが NEO なら、重ねるかどうかを聞く
  const [neoPutModal,setNeoPutModal]=useState(null);

  const addLog=useCallback(msg=>setLogs(p=>[...p,msg]),[]);
  const [isPC,setIsPC]=useState(()=>window.innerWidth>=768);
  useEffect(()=>{const fn=()=>setIsPC(window.innerWidth>=768);window.addEventListener("resize",fn);return()=>window.removeEventListener("resize",fn);},[]);
  const showCutIn=useCallback(data=>setCutin(data),[]);

  const otherPid=active==="p1"?"p2":"p1";
  const activeState=active==="p1"?p1:p2;
  const otherState=active==="p1"?p2:p1;
  const setActiveState=active==="p1"?setP1:setP2;
  const setOtherState=active==="p1"?setP2:setP1;
  // 汎用トリガー/置換が常に最新の盤面を読めるよう ref に保持
  const stateRef=useRef({p1,p2});
  stateRef.current={p1,p2};
  const fireTriggerRef=useRef();
  const firePlayRef=useRef();
  const fireShieldTriggersRef=useRef();
  const onTargetedRef=useRef();
  const enqueueEffectRef=useRef();
  const offerSpellAfterCastRef=useRef();
  // 待ち行列から次の1枚を始めるための参照（リゾルバのアイドルから呼ぶ）
  const beginHandPlayRef=useRef();
  // 誘発の解決後に攻撃を再開する時、その時点の攻撃クリーチャーを見るための参照
  const attackingUidRef=useRef(null);
  const proceedAttackRef=useRef();
  const pendingIdRef=useRef(0);
  const [replacementModal,setReplacementModal]=useState(null);
  // 出る時の置換の確認待ち。1体ずつ聞くので列で持つ
  // （ファイナル革命のように複数体が同時に出ると、1つの state では後勝ちで消えてしまう）
  const [enterReplaceQueue,setEnterReplaceQueue]=useState([]);
  // シールドゾーンに置く時の置換の確認待ち。こちらも同時に複数枚置かれうるので列で持つ
  const [shieldAddQueue,setShieldAddQueue]=useState([]);
  // 置換でシールドゾーンから移したカードの uid。「置かれなかったこと」にするので、
  // シールドゾーンの中身を監視している shieldLeave / Zラッシュの検出からは除く
  const shieldAddReplacedRef=useRef(new Set());
  // ニンジャ・ストライクは「その攻撃中に1度だけ」。攻撃を宣言するたびに false に戻す。
  // 盤面ではなく進行の状態なので state ではなく ref で持つ（誘発の中から読み書きする）
  const ninjaUsedThisAttackRef=useRef(false);
  const [hyperUnlockModal,setHyperUnlockModal]=useState(null);
  const [blockerModal,setBlockerModal]=useState(null);
  // 「各ターンに一度」「ゲーム中に一度」の使用済みキー（`${uid}#a${i}` 起動型 / `${uid}#t${i}` 誘発型）
  const [usedThisTurn,setUsedThisTurn]=useState(()=>new Set());
  const [usedThisGame,setUsedThisGame]=useState(()=>new Set());
  const [activatedModal,setActivatedModal]=useState(null);
  // 墓地・マナからの召喚許可を、そのターンに何回使ったか（{ permKey: 回数 }）
  const [summonUsed,setSummonUsed]=useState({});
  const usedRef=useRef({turn:usedThisTurn,game:usedThisGame});
  usedRef.current={turn:usedThisTurn,game:usedThisGame};
  const isAbilityUsed=(ab,key)=>(ab.oncePerGame&&usedRef.current.game.has(key))||(ab.oncePerTurn&&usedRef.current.turn.has(key));
  const markAbilityUsed=(ab,key)=>{
    if(!key) return;
    if(ab?.oncePerGame) setUsedThisGame(s=>new Set(s).add(key));
    else if(ab?.oncePerTurn) setUsedThisTurn(s=>new Set(s).add(key));
  };

  // 効果を pending キューへ積む（front=true で先頭=LIFO, #6枠組み）
  // 誘発を積んだあと、それを解決しきってから続きを行いたい時に使う。
  // 「ターンの終わり」「バトル」「各ブレイクの前」はどれもこの形。
  const runWhenResolved=(fn)=>{
    continuationsRef.current=[...continuationsRef.current,{fn}];
    setContinuationTick(t=>t+1);
  };
  const enqueueEffect=(entry,{front=false}={})=>{
    if(!entry?.effect) return;
    const e={ id:`pe${++pendingIdRef.current}`, kind:entry.kind||"trigger", priority: entry.priority ?? (entry.ownerPid===active?0:1), ...entry };
    setPending(p=> front?[e,...p]:[...p,e]);
    return e.id;
  };
  enqueueEffectRef.current=enqueueEffect;

  // pending から取り出したエントリを実際に解決開始する
  const resolveEntry=(entry)=>{
    const {effect,ownerPid,srcCard,subjectCard,subjectCards,eventPid,sourceName}=entry;
    // 鬼エンドは「唱えるかどうか」を先に聞く。カット演出は唱えると決めてから出す
    if(entry.kind==="handPlay"){ setHandPlayModal({pid:ownerPid,plays:entry.plays,srcEvent:entry.srcEvent}); return; }
    // 宣言済みの手札プレイ1枚ぶん。演出はプレイの中で出すのでここでは出さない
    if(entry.kind==="handPlayOne"){ beginHandPlayRef.current(ownerPid,entry.play,entry.srcEvent); return; }
    if(entry.onceKey) markAbilityUsed(effect,entry.onceKey);
    showCutIn({title:"効果発動！",cardName:sourceName||srcCard?.name,civ:Array.isArray(srcCard?.civ)?srcCard.civ[0]:srcCard?.civ||"fire"});
    if(effect.type==="chooseTimes"){
      setTemplateChoiceModal({count:effect.count,templates:effect.templates,ownerPid,srcCard});
    } else if(effect.effects?.length){
      setActiveSteps({ steps:effect.effects, stepIdx:0, ownerPid, srcCard, context:{ srcCardUid:srcCard?.uid, subjectCard, subjectCards, eventPid, vars:{} } });
    }
  };

  // 順序選択リゾルバ：アイドル時に pending を1件ずつ解決する。
  //   ① いま待っている能力を一覧にする（ターンプレイヤー → 非ターンプレイヤーの順は崩さない）
  //   ② そこから1つ選んで解決する
  //   ③ 解決しきったらまた ① へ。その間に新しく誘発した能力も一覧に入る
  // 順番を最初にまとめて決めないのが肝。解決の途中で出たクリーチャーの cip も、
  // まだ解決していない能力と一緒に並び直して選べる。
  // #2 直列化: 解決系・対話系モーダルが1つでも開いていれば次を始めない。
  const resolverBusy = activeSteps||templateChoiceModal||triggerOrderModal||replacementModal||gStrikeModal||finalRevModal||hyperUntapModal||hyperTargetedModal||hyperUnlockModal||blockerModal||activatedModal||handPlayModal||handPlayPayModal||handPlayEvoModal||leaveReplaceModal||neoPutModal||enterReplaceQueue.length||shieldAddQueue.length||handoff||winner;
  // 直列化の判定を timer の中から読むための写し。effect の closure に固まった resolverBusy は、
  // 「この timer を張った後に始まった解決」を知らない。別々のレンダーで積まれた更新は
  // 別々のバッチで反映されるので、張り直しの clearTimeout が間に合わず、
  // すでに解決が始まっているのに timer が動いてしまうことがある。
  const resolverBusyRef=useRef(false);
  resolverBusyRef.current=!!resolverBusy;
  useEffect(()=>{
    if(resolverBusy) return;
    // 誘発は setTimeout(…,0) で積まれる（fireTrigger）。1tick 待ってから決めないと、
    // 「いま解決した能力によって誘発した能力」が一覧に間に合わない。
    // pendingEffects が動けばこの effect ごと張り直されるので、待った分は取り戻される。
    const timer=setTimeout(()=>{
      if(resolverBusyRef.current) return;   // 張った後に解決が始まっていたら何もしない
      // 唱え終えた呪文を墓地（チャージャーならマナ）へ置く。誘発の解決より先に済ませる ―
      // 呪文は「解決しきったら墓地に置く」までがひと続きで、置換が効くかどうかは
      // その時点の盤面で決まる（総合ルール604.2）。
      // 待っている本体が pending から消えている＝その呪文を解決しきった、ということ
      // （ここに来た時点で解決中のものは無いので activeSteps も無い）
      // 呪文の解決は入れ子になりうる（呪文の効果で別の呪文を唱える）ので、
      // 先頭だけでなく「本体がもう pending にいないもの」を探して片付ける
      const cleanup=spellAfterCastRef.current.find(cu=>!pendingRef.current.some(e=>e.id===cu.afterId));
      if(cleanup){
        const rest=spellAfterCastRef.current.filter(cu=>cu!==cleanup);
        spellAfterCastRef.current=rest;
        setPendingSpellAfterCast(rest);
        finishCastRef.current(cleanup);
        return;
      }
      // 「攻撃する時」の誘発を解決しきったら、預かっていた攻撃先へ進む
      const pending=pendingRef.current;
      if(pending.length===0&&pendingAttackRef.current){
        const {intent}=pendingAttackRef.current;
        pendingAttackRef.current=null;
        setPendingAttack(null);
        setTimeout(()=>proceedAttackRef.current(intent),0);
        return;
      }
      // 解決しきるのを待っていた続き（ターンの終わり／バトル／ブレイク）を1件ずつ進める。
      // ここで待たずに進めると、誘発より先に続きが走ってしまう
      if(pending.length===0&&continuationsRef.current.length){
        const [next,...rest]=continuationsRef.current;
        continuationsRef.current=rest;
        setContinuationTick(t=>t+1);
        setTimeout(next.fn,0);
        return;
      }
      if(pending.length===0) return;
      const minP=Math.min(...pending.map(e=>e.priority));
      const group=pending.filter(e=>e.priority===minP);
      // 呪文と「手札から使うか聞く」宣言は順序固定（割り込ませず enqueue 順で解決）。
      // 待っている能力が2件以上、または任意誘発(単体でも)は選択モーダル。
      // 起動型能力はプレイヤーが既に「使う」と宣言しているので確認しない。
      const spell=group.find(e=>e.kind==="spell"||e.kind==="handPlay");
      if(spell){
        const taken=takePending(spell.id);
        if(taken) resolveEntry(taken);
      } else if(group.length>1 || (group[0].effect?.optional && group[0].kind!=="activated")){
        setTriggerOrderModal({priority:minP});
      } else {
        const taken=takePending(group[0].id);
        if(taken) resolveEntry(taken);
      }
    },0);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[resolverBusy,pendingEffects,pendingAttack,continuationTick,pendingSpellAfterCast]);

  // extra: uid 以外の選択結果（「プレイヤーを1人選ぶ」「G-NEO の置換」など）。
  // selectedUids は「uid の配列」という契約があり、case "battle" が先頭要素を uid とみなしたり
  // stepDone が配列長で判定したりするので、混ぜずに ctx へ載せる。
  const runStep = useCallback((selectedUids, extra) => {
    setActiveSteps(prev => {
      if (!prev) return null;
      const stepCtx = extra ? { ...prev.context, ...extra } : prev.context;
      const updatedCtx = executeEffect(prev.steps[prev.stepIdx], selectedUids, stepCtx, prev.ownerPid, p1, setP1, p2, setP2, addLog, prev.srcCard);
      // 「相手がこのクリーチャーを選んだ時」：効果の対象に選ばれた場合もここで誘発させる
      if (selectedUids && selectedUids.length) {
        setTimeout(() => onTargetedRef.current && onTargetedRef.current(prev.ownerPid, selectedUids), 0);
      }
      // ステップ内で破壊されたカードの leave/destroyed/battleDestroy を発火（A7）
      if (updatedCtx.destroyedThisStep && updatedCtx.destroyedThisStep.length) {
        const list = updatedCtx.destroyedThisStep;
        delete updatedCtx.destroyedThisStep;
        list.forEach(d => setTimeout(() => { fireTriggerRef.current("leave",{sourcePid:d.ownerPid,subjectCard:d.card}); fireTriggerRef.current("destroyed",{sourcePid:d.ownerPid,subjectCard:d.card}); if(d.viaBattle) fireTriggerRef.current("battleDestroy",{sourcePid:d.ownerPid,subjectCard:d.card}); }, 0));
      }
      // ステップ内でシールドが置かれた時（DARK MEMORY等）。置換を挟んでから shieldAdded を発火する
      if (updatedCtx.shieldAdded && updatedCtx.shieldAdded.length) {
        const list = updatedCtx.shieldAdded;
        delete updatedCtx.shieldAdded;
        list.forEach(a => setTimeout(() => putShieldsRef.current(a.ownerPid, a.cards), 0));
      }
      // ステップ内で手札が捨てられた時の opponentDiscard を発火（不死の黄昏司祭等）
      if (updatedCtx.discardedBy && updatedCtx.discardedBy.length) {
        const discards = updatedCtx.discardedBy;
        delete updatedCtx.discardedBy;
        // 何枚まとめて捨てても、プレイヤーごとに1回の出来事として誘発させる。
        // 捨てたカードは subjectCards で渡すので、誘発側はその中から選べる
        discards.forEach(d => setTimeout(() =>
          fireTriggerRef.current("discard",{ sourcePid: d.pid, subjectCards: d.cards }), 0));
      }
      // シールドが離れた時（zRush 解放と shieldLeave）はシールドゾーンを監視する状況起因処理で拾うので、
      // ここでは何もしない。
      if (updatedCtx.castSpell) {
        const { card: castFace, origCard, ownerPid: castOwnerPid, fromZone: castFrom,
                afterCast, afterCastSource, paid: castPaid, manaTapped: castManaTapped } = updatedCtx.castSpell;
        delete updatedCtx.castSpell;
        const castCard = origCard || castFace;   // ゾーンを動かすのは元のカード
        const castMain = spellMainEffect(castFace);
        const isCharger = castFace.keywords?.includes("charger");
        // 本体を積んでから、その id を待つ後始末を積む（順番が逆だと解決前に墓地へ置いてしまう）
        setTimeout(() => {
          // #6: 呪文解決中に唱えた呪文は先頭へ（LIFO近似）。墓地順B→Aの厳密化は今後の課題。
          const afterId = castMain
            ? enqueueEffectRef.current({ kind:"spell", effect:castMain, ownerPid:castOwnerPid, srcCard:castFace, sourceName:castFace.name }, { front:true })
            : null;
          queueSpellAfterCastRef.current({ pid: castOwnerPid, card: castCard, face: castFace,
            fromZone: castFrom || "hand", to: isCharger ? "mana" : "grave", afterId,
            afterCast, afterCastSource });
        }, 0);
        setTimeout(() => fireTriggerRef.current("castSpell", { sourcePid:castOwnerPid, subjectCard:castCard, fromZone:castFrom || "hand", method:"cast", paid: !!castPaid, manaTapped: castManaTapped || 0 }), 0);
      }
      // 効果でカードを引いた時（lastCard = 引いた結果その山札が0枚になったか）
      if (updatedCtx.drewCards && updatedCtx.drewCards.length) {
        const list = updatedCtx.drewCards;
        delete updatedCtx.drewCards;
        list.forEach(d => setTimeout(() => fireTriggerRef.current("draw", { sourcePid: d.pid, lastCard: d.lastCard }), 0));
      }
      // 効果でクリーチャーがバトルゾーンに出た時（method:"put"/"summon"）。
      // 「出す」効果はコストを支払わないので paid は付いていない＝false になる
      if (updatedCtx.creatureEnteredBz && updatedCtx.creatureEnteredBz.length) {
        const list = updatedCtx.creatureEnteredBz;
        delete updatedCtx.creatureEnteredBz;
        // 「出た時」は出し方を問わず誘発する。cip も triggers:[{on:"creaturePutBz"}] なので
        // ここは fireTrigger に任せるだけでよい（自分自身のぶんも他カードの反応もまとめて拾う）
        list.forEach(e => {
          if (isCreatureSide(e.card)) {
            setTimeout(() => putCreatureBzRef.current(e.ownerPid, e.card, e.method, { paid: !!e.paid, manaTapped: e.manaTapped || 0 }), 0);
          }
        });
      }
      // 効果でカードを実行した時（「コストを支払わずに実行してもよい」でそう実行した）。
      // 呪文・クリーチャー・タマシード・城を区別せず1本で拾うので、castSpell / creatureEnteredBz には
      // 相乗りしない（castSpell は単数で上書きされ、creatureEnteredBz はクリーチャーだけに絞られるため）
      if (updatedCtx.playedCards && updatedCtx.playedCards.length) {
        const list = updatedCtx.playedCards;
        delete updatedCtx.playedCards;
        list.forEach(e => setTimeout(() => firePlayRef.current(e.ownerPid, e.card,
          { paid: !!e.paid, manaTapped: e.manaTapped || 0, fromZone: e.fromZone || "hand" }), 0));
      }
      // 「このクリーチャーの『出た時』能力を1つ使う」（～歴史ある王騎士～ の超魂X）
      if (updatedCtx.usePlayTrigger) {
        const { ownerPid: upid, cardUid } = updatedCtx.usePlayTrigger;
        delete updatedCtx.usePlayTrigger;
        setTimeout(() => usePlayTriggerRef.current(upid, cardUid), 0);
      }
      // 効果でシールドが手札に加わった時の「S・トリガー」
      if (updatedCtx.shieldTriggerCards && updatedCtx.shieldTriggerCards.length) {
        const list = updatedCtx.shieldTriggerCards;
        delete updatedCtx.shieldTriggerCards;
        setTimeout(() => {
          for (const pid of ["p1", "p2"]) {
            const cards = list.filter(x => x.ownerPid === pid).map(x => x.card);
            if (cards.length) fireShieldTriggersRef.current(cards, pid);
          }
        }, 0);
      }
      // 効果によるバトルに勝った時（攻撃によるバトルは resolveAttackCreature から発火）
      if (updatedCtx.battleWonBy) {
        const { pid: wpid, card: wcard } = updatedCtx.battleWonBy;
        delete updatedCtx.battleWonBy;
        setTimeout(() => fireTriggerRef.current("battleWin", { sourcePid: wpid, subjectCard: wcard }), 0);
      }
      // EXWIN: 能力による特殊勝利
      if (updatedCtx.winGame) {
        const { pid: wpid, reason } = updatedCtx.winGame;
        delete updatedCtx.winGame;
        addLog(`[EXWIN] ${wpid.toUpperCase()} の勝利！`);
        setWinReason(reason);
        setWinner(wpid.toUpperCase());
        return null;
      }
      // 「ターンの残りをとばす」。待機中の効果ごと消して次のターンへ進むので、
      // この解決もここで打ち切る（setActiveSteps の更新関数の中からは呼べないので1tick 遅らせる）
      if (updatedCtx.skipRestOfTurn) {
        delete updatedCtx.skipRestOfTurn;
        setTimeout(() => skipRestOfTurnRef.current(), 0);
        return null;
      }
      // 「そうしたら」「そうした場合」: 直前のステップを実際に行わなかったら以降は起こらない
      if (shouldStopChain(prev.steps, prev.stepIdx, updatedCtx)) {
        addLog(prev.steps[prev.stepIdx].type === "meteorBurn"
          ? "メテオバーンを支払わなかったため、以降の効果は発生しない"
          : "直前の効果を行わなかったため、「そうしたら」以降の効果は発生しない");
        return null;
      }
      let nextIdx = prev.stepIdx + 1;
      // Skip conditional steps when their precondition is not met
      while (nextIdx < prev.steps.length && (
        (prev.steps[nextIdx].type === "graveToBz" && prev.steps[nextIdx].owner === "destroyed" && !updatedCtx.destroyedCreatureOwner) ||
        (prev.steps[nextIdx].type === "breakShield" && !updatedCtx.etbBattleWon) ||
        // 「その2体をバトルさせる」: 出せるクリーチャーがいなければバトルも起こらない
        (prev.steps[nextIdx].type === "battle" && prev.steps[nextIdx].selfFrom === "lastPut" && !(updatedCtx.lastPutBz || []).length) ||
        // onlyIf: 変数の値が条件に合わなければ、そのステップ「だけ」を飛ばす
        !stepConditionMet(prev.steps[nextIdx], updatedCtx)
      )) {
        nextIdx++;
      }
      if (nextIdx < prev.steps.length) return { ...prev, stepIdx: nextIdx, context: updatedCtx };
      // 一連の解決が完了 → activeSteps を空にし、リゾルバが次の pending を処理（#2 直列化）
      return null;
    });
  }, [p1, p2, addLog]);

  // G-NEO進化クリーチャーの除去耐性。下のカードすべてを行き先へ送り、本体はバトルゾーンに残す。
  // 行き先は置換元に従う（破壊なら墓地、バウンスなら手札…）。
  // 下のカードが0枚になるので、以後そのクリーチャーは G-NEO進化クリーチャーではなくなり、
  // 進化クリーチャーでもなくなる（＝出たターンなら召喚酔いが復活する）。
  const sacrificeGNeoBases=(card,ownerPid,to)=>{
    const setSt=ownerPid==="p1"?setP1:setP2;
    const bases=stateRef.current[ownerPid].battle.find(c=>c.uid===card.uid)?.evolutionBase||[];
    const n=bases.length;
    setSt(s=>{
      const live=s.battle.find(c=>c.uid===card.uid);
      if(!live?.evolutionBase?.length) return s;
      const moved=live.evolutionBase.map(c=>({...c,tapped:false,faceUp:false}));
      const battle=s.battle.map(c=>c.uid===card.uid?{...c,evolutionBase:[]}:c);
      if(to==="hand")   return {...s,battle,hand:[...s.hand,...moved]};
      if(to==="mana")   return {...s,battle,mana:[...s.mana,...moved]};
      if(to==="shield") return {...s,battle,shields:[...s.shields,...moved],shieldAddedThisTurn:true};
      if(to==="deck")   return {...s,battle,deck:[...s.deck,...moved]};
      return {...s,battle,grave:[...s.grave,...moved]};
    });
    addLog(`[G-NEO] ${card.name} のかわりに下のカード${n}枚が${ZONE_LABELS[to]||"墓地"}へ`);
    if(to==="shield") setTimeout(()=>putShieldsRef.current(ownerPid,bases),0);
  };

  // 効果でバトルゾーンを離れるカードに、今かけられる置換を1つ返す（無ければ null）。
  // 順番はバトルによる破壊（processVictims）と同じ: エスケープ → G-NEO → replaceLeave。
  // asked は「そのカードについて既に聞いた置換の種類」。中止したものを聞き直さないために使う。
  const leaveReplacementFor=(card,ownerPid,to,asked)=>{
    const st=stateRef.current[ownerPid];
    const live=st.battle.find(c=>c.uid===card.uid);
    if(!live) return null;
    const seen=k=>(asked||[]).includes(`${card.uid}#${k}`);
    // エスケープは「破壊されるかわりに」なので、墓地へ送る効果にだけ効く
    if(to==="grave"&&!seen("escape")&&hasEscapeNow(live,ownerPid)&&st.shields.length>0){
      return { kind:"escape", title:"エスケープ（置換効果）",
        message:`${card.name} は破壊されます。\n墓地に置く代わりに、自分のシールドを1つ手札に加えてもよい（エスケープ）。`,
        applyLabel:"エスケープ（シールド→手札）", cancelLabel:"例外処理で中止（通常どおり）" };
    }
    // 「このクリーチャーは離れない」。置換ではなく禁止だが、他の3つと同じ窓口に並べることで
    // §0 のとおり必ず「例外処理で中止」して通常どおり離れさせられる
    if(!seen("cantLeave")&&hasKeyword(live,"cantLeave")){
      return { kind:"cantLeave", title:"離れない",
        message:`${card.name} は${ZONE_LABELS[to]||"墓地"}に置かれようとしています。\nこのクリーチャーは離れません。`,
        applyLabel:"離れない（そのまま残る）", cancelLabel:"例外処理で中止（通常どおり離れる）" };
    }
    if(!seen("gneo")&&isGNeoEvolution(live)){
      return { kind:"gneo", title:"G-NEO進化（置換効果）",
        message:`${card.name} はバトルゾーンを離れます。\nかわりに下のカードすべてを${ZONE_LABELS[to]||"墓地"}に置いてもよい。`,
        applyLabel:`かわりに下のカードを${ZONE_LABELS[to]||"墓地"}へ`, cancelLabel:"例外処理で中止（通常どおり離れる）" };
    }
    const lr=findLeaveReplacement(st,live,to,{ ownerPid, activePid: active });
    if(lr&&!seen("replaceLeave")){
      const leaveText=`${card.name} は${lr.rule.from==="destroy"?"破壊されます":"バトルゾーンを離れます"}。`;
      // to:"effect" =「かわりに〜する」。ゾーンへ動かすのではなく、書かれた効果を行う。
      // 本体はバトルゾーンに残る（エスケープと同じ流儀）
      if(lr.rule.to==="effect"){
        // 行えない置換は提示しない（他にクリーチャーがいないのに身代わりで生き延びるのを防ぐ）
        if(!canRunLeaveEffect(lr,ownerPid,live)) return null;
        const what=lr.rule.effects?.[0]?.label||"かわりの効果";
        return { kind:"replaceLeave", to:"effect", rule:lr.rule, src:lr.card, title:`${lr.card.name}（置換効果）`,
          message:`${leaveText}\nかわりに「${what}」を行ってもよい。`,
          applyLabel:`かわりに ${what}`, cancelLabel:"例外処理で中止（通常どおり）" };
      }
      const zl=LEAVE_TO_LABELS[lr.rule.to||"mana"]||"マナゾーン";
      return { kind:"replaceLeave", to:lr.rule.to||"mana", title:`${lr.card.name}（置換効果）`,
        message:`${leaveText}\n${ZONE_LABELS[to]||"墓地"}に置く代わりに、${zl}に置いてもよい。`,
        applyLabel:`かわりに${zl}へ`, cancelLabel:"例外処理で中止（通常どおり）" };
    }
    return null;
  };

  // to:"effect" の置換が実際に行えるか。1つ目のステップに対象があるかだけを見る
  //（選択の要らない自動ステップなら常に行える）
  const canRunLeaveEffect=(lr,ownerPid,card)=>{
    const step=lr.rule.effects?.[0];
    if(!step) return false;
    const oPid=ownerPid==="p1"?"p2":"p1";
    const selfSt=stateRef.current[ownerPid], otherSt=stateRef.current[oPid];
    // notSelf（「自分の**他の**〜」）が置換元自身を除けるよう srcCardUid を渡す。
    // subjectCard は applyLeaveEffect と揃える（subject:true のステップが空振りしないように）
    const ctx={ vars:{}, srcCardUid:lr.card.uid, subjectCard:card };
    const cand=getEffectCandidates(step,selfSt,otherSt,ctx,
      ownerPid==="p1"?selfSt:otherSt, ownerPid==="p1"?otherSt:selfSt, lr.card);
    // 対象を選ぶステップなら候補が1つ以上要る（候補0でも isAuto が立つので併せて見る）
    return stepSelectsCards(step.type) ? cand.candidates.length>0 : true;
  };

  // to:"effect" の置換を適用する。本体は動かさず、書かれた効果を解決待ちに積むだけ
  const applyLeaveEffect=(card,ownerPid,rep)=>{
    addLog(`[置換] ${card.name} は離れるかわりに「${rep.rule.effects?.[0]?.label||"効果"}」`);
    // 離れようとしていたカードを subjectCard として渡す。これで置換の効果の中から
    // 「このクリーチャーの〜」を subject:true で指せる（例: パワーを+5000する）
    enqueueEffectRef.current({ kind:"trigger", effect:{ effects:rep.rule.effects },
      ownerPid, srcCard:rep.src, subjectCard:card, sourceName:rep.src?.name });
  };

  // 効果を実行する前の割り込み。決めた内容を extra に載せて runStep へ渡す。
  //   ① バトルゾーンを離れるカードに置換（エスケープ / G-NEO / replaceLeave）があれば聞く
  //   ② 効果でバトルゾーンに出すカードが NEO進化なら、重ねるか聞く
  // どちらも1枚ずつ順に聞き、決まったものから extra に積んでいく。
  const advanceStep=(selectedUids,extra)=>{
    const cur=activeStepsRef.current;
    const step=cur?.steps?.[cur.stepIdx];
    if(!step){ runStep(selectedUids,extra); return; }
    const ctx=cur.context||{};
    const done=extra||{};
    const to=BZ_LEAVE_DEST[step.type];
    const exempt=done.leaveExempt||[];
    for(const v of leavingBzCards(step,selectedUids,ctx,p1,p2,cur.ownerPid)){
      if(exempt.includes(v.card.uid)) continue;    // 置換済み。もう離れないので聞かない
      const rep=leaveReplacementFor(v.card,v.ownerPid,to,done.leaveAsked);
      if(rep){ setLeaveReplaceModal({victim:v,to,rep,selectedUids,extra:done}); return; }
    }
    const neo=enteringBzCards(step,selectedUids,ctx,p1,p2,cur.ownerPid)
      .filter(v=>evolutionSpec(v.card)?.neo&&!(done.neoBases&&v.card.uid in done.neoBases));
    if(neo.length){
      const st=stateRef.current[neo[0].ownerPid];
      setNeoPutModal({put:neo[0],candidates:evolutionCandidates(neo[0].card,st),selectedUids,extra:done});
      return;
    }
    runStep(selectedUids,extra);
  };

  const triggerEffect=(effect,ownerPid,selfSnap,setSelf,otherSnap,setOther,sourceName,srcCardOverride,subjectCard)=>{
    if(!effect) return;
    const srcCard=srcCardOverride||cardDb.find(c=>c.name===sourceName)||{name:sourceName};
    const kind=(srcCard?.type==="spell"||srcCard?.type==="twinpact")?"spell":"trigger";
    enqueueEffect({ kind, effect, ownerPid, srcCard, subjectCard, sourceName:sourceName||srcCard?.name });
  };

  // シールドゾーンから手札に加わったカードの「S・トリガー」を提示する。
  // S・トリガーは「手札に加える時、コストを支払わずに"すぐ実行"してもよい」能力なので、
  // 鬼エンド／D・D・D と同じ手札宣言プレイの枠組みに乗せる（HandPlayModal → playFromHandDeclared）。
  //   → クリーチャーはバトルゾーンへ出て cip が誘発し、呪文は唱えた後に墓地へ行く。使わないことも選べる
  // 呼ばれた時点でカードはすでに手札にある（finalizeBreak / shieldToHand が先に手札へ加える）。
  // G・ストライクの除外はブレイク時の話なので、呼び出し側で済ませてから渡すこと。
  const offerSTriggers=(cards,ownerPid)=>{
    if(!cards?.length) return;
    const oPid=ownerPid==="p1"?"p2":"p1";
    const st=stateRef.current[ownerPid];
    const plays=[];
    for(const c of cards){
      // 革命2 の判定はここ（＝手札に加わった後のシールド枚数）で行う
      const face=sTriggerSide(c,st);
      if(!face) continue;
      // 呪文を唱えられない状態なら、呪文の S・トリガーは使えない（ラフルル・ラブ等）。
      // sTriggerSide が呪文面を返した場合は side:"spell" が付いている（クリーチャーのSTは対象外）
      const deny=spellDenyReason(face,st,stateRef.current[oPid])
        // クリーチャーの S・トリガーは「出す」ので、出せない状態なら使えない。
        // 相手のターン中でも、縛られている側の「このターン出した数」で数える
        ||(isCreatureSide(face)?creaturePutDeny(stateRef.current,ownerPid,"hand",c):null);
      if(deny){addLog(`ST 「${face.name}」は${deny}`);continue;}
      // 手札に残っていないカードは実行できない（別の効果で動いた場合）
      if(!st.hand.some(h=>h.uid===c.uid)) continue;
      plays.push({ card:c, face:face===c?undefined:face, kind:"sTrigger", cost:null });
    }
    if(!plays.length) return;
    enqueueEffectRef.current({
      kind:"handPlay", effect:{ label:"S・トリガー" }, ownerPid,
      sourceName:"S・トリガー", priority:2,
      plays, srcEvent:{ stCards:cards },
    });
  };
  // 旧名。ブレイク（finalizeBreak）と効果による shieldToHand の両方から呼ぶ。
  // ブレイク演出のあとに提示したいので delay を受ける
  const fireShieldTriggers=(cards,ownerPid,{delay=0}={})=>{
    if(!cards?.length) return;
    setTimeout(()=>offerSTriggers(cards,ownerPid),delay);
  };

  // 汎用トリガー・ディスパッチャ
  // クリーチャーがバトルゾーンに出た時の入口。cip（creaturePutBz）はここからしか発火しない。
  // 「出る時、かわりに〜」の置換（replaceEnter）はここで挟む。置換したら cip は誘発しない。
  //
  // カードはいったんバトルゾーンに置かれてからここへ来る（呼び出し元が state を更新してから呼ぶ）。
  // cip の発火がこの1か所に集まっているので、置換した時は「誘発を止めて行き先へ移す」だけで
  // 「出なかったこと」にできる。
  // paid:「コストを支払って出したか」。method（召喚したか＝"summon"、そうでないか＝"put"）とは
  // 独立した軸で、
  // 「S・トリガー＝召喚だが未払い」「D・D・D＝召喚で支払い済み」のように組み合わさる
  // manaTapped は実際にタップしたマナゾーンのカードの枚数（コスト0や軽減で0枚のこともある）
  const putCreatureBz=(ownerPid,card,method,{fromHyper=false, paid=false, manaTapped=0}={})=>{
    const fire=()=>fireTriggerRef.current("creaturePutBz", { sourcePid:ownerPid, subjectCard:card, method, paid, manaTapped });
    // 超次元ゾーンから出したものは置換しない（そうしないと永久に出られない）
    if(fromHyper){ fire(); return; }
    const hit=findEnterReplacement(card,ownerPid,stateRef.current,active);
    if(!hit){ fire(); return; }
    setEnterReplaceQueue(q=>[...q,{ownerPid,card,hit,fire}]);
  };
  const putCreatureBzRef=useRef();
  putCreatureBzRef.current=putCreatureBz;

  // 「このクリーチャーの『出た時』能力を1つ使ってもよい」（～歴史ある王騎士～ の超魂X）。
  // 能力の持ち主は ctx.srcCardUid ＝ 超魂Xで与えられていれば**上のクリーチャー**なので、
  // 拾うのはそのクリーチャー自身の cip。出方の条件が付いた能力は plainPutTriggers が外す。
  const usePlayTriggerOf=(ownerPid,cardUid)=>{
    const card=stateRef.current[ownerPid].battle.find(c=>c.uid===cardUid);
    if(!card) return;
    const trs=plainPutTriggers(card);
    if(!trs.length){ addLog(`${ownerPid.toUpperCase()}: ${card.name} に使える「出た時」能力がない`); return; }
    const run=tr=>{
      const oPid=ownerPid==="p1"?"p2":"p1";
      addLog(`${ownerPid.toUpperCase()}: ${card.name} の「出た時」能力をもう一度使う`);
      triggerEffect(tr,ownerPid,stateRef.current[ownerPid],ownerPid==="p1"?setP1:setP2,
        stateRef.current[oPid],ownerPid==="p1"?setP2:setP1,card.name,{...card},card);
    };
    if(trs.length===1){ run(trs[0]); return; }
    setCipChoiceModal({ ownerPid, card, triggers:trs, run });
  };
  const usePlayTriggerRef=useRef();
  usePlayTriggerRef.current=usePlayTriggerOf;
  // 誘発能力の見出し。トリガー自身の label が無ければ、中のステップの label を連ねる
  const triggerLabel=tr=>tr.label||(tr.effects||[]).map(e=>e.label).filter(Boolean).join(" / ")||"「出た時」の能力";

  // シールドゾーンにカードが置かれた時の入口。shieldAdded はここからしか発火しない。
  // 「シールドゾーンにカードを置く時、かわりに〜」の置換（replaceShieldAdd）はここで挟む。
  //
  // replaceEnter と同じ流儀で、カードはいったんシールドゾーンに置かれてからここへ来る。
  // 置換したぶんはシールドゾーンから移すだけで「置かれなかったこと」にできる。
  // 同時に複数枚置かれた時は1枚ずつ聞き、1枚でも残れば shieldAdded は誘発する。
  const putShields=(ownerPid,cards)=>{
    const list=(cards||[]).filter(Boolean);
    if(!list.length) return;
    const batch={left:list.length,done:false};
    const fire=()=>{
      if(batch.done) return;
      batch.done=true;
      if(batch.left>0) fireTriggerRef.current("shieldAdded",{sourcePid:ownerPid});
    };
    const hits=list.map(card=>({card,hit:findShieldAddReplacement(card,ownerPid,stateRef.current,active)}))
      .filter(x=>x.hit);
    if(!hits.length){ fire(); return; }
    setShieldAddQueue(q=>[...q,...hits.map((x,i)=>({ownerPid,card:x.card,hit:x.hit,batch,
      fire:i===hits.length-1?fire:null}))]);
  };
  const putShieldsRef=useRef();
  putShieldsRef.current=putShields;

  const applyShieldAddReplacement=(ownerPid,card,rule)=>{
    const setSt=ownerPid==="p1"?setP1:setP2;
    const to=rule.to||"grave";
    // 「置かれなかったこと」にするので、シールドゾーン監視の shieldLeave / Zラッシュからは除く
    shieldAddReplacedRef.current.add(card.uid);
    setSt(s=>{
      const target=s.shields.find(c=>c.uid===card.uid);
      if(!target) return s;
      const shields=s.shields.filter(c=>c.uid!==card.uid);
      const moved={...target,tapped:false,faceUp:false};
      if(to==="hand") return {...s,shields,hand:[...s.hand,moved]};
      if(to==="mana") return {...s,shields,mana:[...s.mana,moved]};
      if(to==="deck") return {...s,shields,deck:[...s.deck,moved]};
      return {...s,shields,grave:[...s.grave,moved]};
    });
    addLog(`[置換] ${ownerPid.toUpperCase()}: 「${card.name}」はシールドゾーンに置かれるかわりに${SHIELD_ADD_TO_LABELS[to]}へ`);
  };
  // 置換で超次元ゾーンへ送られたカードを、そのプレイヤーのターンのはじめに出す。
  // 出どころが超次元ゾーンなので、ここで出す分は replaceEnter を再適用しない
  const releaseFromHyper=(pid)=>{
    const st=stateRef.current[pid];
    const due=(st?.hyper||[]).filter(c=>c.releaseAtStartOfTurn);
    if(!due.length) return;
    const setSt=pid==="p1"?setP1:setP2;
    const uids=due.map(c=>c.uid);
    const put=due.map(c=>{const m={...c,tapped:false,faceUp:false,enteredThisTurn:true,
      summonedThisTurn:!hasKeyword(c,"speedAttacker")};delete m.releaseAtStartOfTurn;return withJustDiver(m);});
    setSt(s=>({...s,hyper:(s.hyper||[]).filter(c=>!uids.includes(c.uid)),battle:[...s.battle,...put]}));
    addLog(`${pid.toUpperCase()}: 超次元ゾーンから ${put.map(c=>c.name).join("、")} を出した`);
    put.forEach(c=>setTimeout(()=>putCreatureBzRef.current(pid,c,"put",{fromHyper:true}),0));
  };
  const releaseFromHyperRef=useRef();
  releaseFromHyperRef.current=releaseFromHyper;
  // 置換を適用する: バトルゾーンから抜いて超次元ゾーンへ置く。cip は誘発させない
  const applyEnterReplacement=(ownerPid,card,rule)=>{
    const setSt=ownerPid==="p1"?setP1:setP2;
    const to=rule.to||"hyper";
    const release=rule.release==="startOfOwnerTurn";
    setSt(s=>{
      const {newBattle,extracted}=extractFromBattle(s.battle,card.uid);
      if(!extracted.length) return s;
      // 超次元ゾーンだけは表向き（公開領域）。それ以外のゾーンは通常どおり裏向きで置く
      const moved=extracted.map(c=>({...c,tapped:false,faceUp:to==="hyper",enteredThisTurn:false,summonedThisTurn:false,
        ...(release?{releaseAtStartOfTurn:true}:{})}));
      if(to==="mana")  return {...s,battle:newBattle,mana:[...s.mana,...moved]};
      if(to==="grave") return {...s,battle:newBattle,grave:[...s.grave,...moved]};
      if(to==="hand")  return {...s,battle:newBattle,hand:[...s.hand,...moved]};
      return {...s,battle:newBattle,hyper:[...(s.hyper||[]),...moved]};
    });
    addLog(`[置換] ${ownerPid.toUpperCase()}: 「${card.name}」はバトルゾーンに出るかわりに${ENTER_TO_LABELS[to]}へ`);
  };

  // ゾーン走査型: creatureEnter/selfDraw/shieldLeave/shieldAdded/opponentDiscard（opts.sourcePid）
  // 攻撃型: attack（opts.sourcePid, opts.attackerUid）
  // 離脱カード固有型: leave/destroyed/battleDestroy（opts.card, opts.ownerPid）
  // 汎用トリガー・ディスパッチャ
  // event: play/creaturePutBz/castSpell/leave/destroyed/battleDestroy/attack/draw/discard/shieldAdded/shieldLeave/endOfTurn
  // ev: { sourcePid, subjectCard?, method?("summon"|"put"), firstThisTurn? }
  const fireTrigger=(event,evIn={})=>{
    const cur=stateRef.current;
    // 「各ターン◯回しか〜できない」（staticDeny の maxPerTurn）が見る回数をここで数える。
    // 唱えた／出たの入口は複数あるが、どれも最後はこの誘発を通るので、数えるのはここ1か所でよい。
    // ターンごとに数え直す（advanceToNextTurn で両者ぶん0に戻す）
    if(TURN_COUNT_KEY[event]&&evIn.sourcePid){
      const key=TURN_COUNT_KEY[event];
      (evIn.sourcePid==="p1"?setP1:setP2)(s=>({...s,[key]:(s[key]||0)+1}));
    }
    // turnOf 判定用に「今どちらのターンか」を載せる。
    // 複数枚のイベント（subjectCards）でも subjectCard を先頭に揃えておき、
    // 「このカード自身に起きた時」の経路が単数・複数のどちらでも同じに書けるようにする
    const ev={...evIn, activePid: evIn.activePid || active,
      subjectCard: evIn.subjectCard || evIn.subjectCards?.[0]};
    const runOne=(card,ownerPid,tr,subject)=>{
      if(tr.hyperOnly&&!card.hyperMode) return;
      if(tr.condition&&!checkGrantCondition(tr.condition,stateRef.current[ownerPid],card,stateRef.current[ownerPid==="p1"?"p2":"p1"])) return;
      // 「各ターンに一度」「ゲーム中に一度」の誘発は使用済みなら発火しない
      const idx=getCardTriggers(card).indexOf(tr);
      const onceKey=(tr.oncePerTurn||tr.oncePerGame)?`${card.uid}#t${idx}`:null;
      if(onceKey&&isAbilityUsed(tr,onceKey)) return;
      // 誘発を pending キューへ。同一tickに積まれた分が「同時誘発」としてまとめてリゾルバで順序選択される。
      enqueueEffect({ kind:"trigger", effect:tr, ownerPid, srcCard:{...card}, subjectCard:subject, subjectCards:eventCards(ev),
        eventPid:ev.sourcePid, sourceName:card.name,
        onceKey, onceLabel: tr.oncePerGame?"ゲーム中に一度":tr.oncePerTurn?"各ターンに一度":null });
    };
    const subj=ev.subjectCard;
    // 1) 主体カード自身の triggers。ここで扱うのは target:"this"（＝自分自身に起きた出来事）だけ。
    //    離脱後でゾーンに無くても発火させたいので、ゾーンを見ずに回す。
    //    ただし SUBJECT_MUST_BE_IN_BZ のイベントは、主体がバトルゾーンに残っている時だけ発火する。
    //    self/opponent/both のような「プレイヤーのイベントを見張る」能力はカードがバトルゾーン等に
    //    いる間だけ有効なので、ここでは扱わず 2) に任せる。
    //    （呪文面で唱えたツインパクトが、墓地にありながらクリーチャー面の
    //      「自分が呪文を唱えた時」を自分で誘発してしまうのを防ぐ）
    const subjInBz=!subj||!ev.sourcePid||(cur[ev.sourcePid]?.battle||[]).some(c=>c.uid===subj.uid);
    if(subj&&ev.sourcePid&&(subjInBz||!SUBJECT_MUST_BE_IN_BZ.has(event))){
      getCardTriggers(subj).forEach(tr=>{
        if(triggerScope(tr,event)!=="this") return;
        if(matchTrigger(tr,event,ev.sourcePid,subj,ev)) runOne(subj,ev.sourcePid,tr,subj);
      });
    }
    // 2) 監視カード（バトルゾーン＋表向きシールド。shieldAdded は墓地の自己蘇生系も対象）
    ["p1","p2"].forEach(watcherPid=>{
      const st=cur[watcherPid];
      const watchers=[...st.battle,...st.shields.filter(s=>s.faceUp),...(event==="shieldAdded"?st.grave:[])];
      watchers.forEach(card=>{
        getCardTriggers(card).forEach(tr=>{
          if(subj&&card.uid===subj.uid&&triggerScope(tr,event)==="this") return; // 1) で処理済み
          if(matchTrigger(tr,event,watcherPid,card,ev)) runOne(card,watcherPid,tr,subj);
        });
      });
    });
    // 3) 手札からの宣言型プレイ（鬼エンド / D・D・D）。1)2) と違い手札を見るので別枠。
    offerHandPlays(event,ev);
  };
  fireTriggerRef.current=fireTrigger;
  // カードを実行した時（＝プレイした時）の入口。putCreatureBz / putShields と同じ作法で、
  // 「play はここからしか発火しない」を保つ。
  // 実行＝召喚する／唱える／タマシード・城・フィールドを使うこと。コストを支払わない実行も、
  // 効果による実行も含む。**革命チェンジ・侵略・Jクライムの入れ替えと、効果で「出す」ことは含まない**
  // （出てはいるが実行していない）。出る時の置換で出られなくても、実行はしたので誘発する。
  const firePlay=(ownerPid,card,{paid=false,manaTapped=0,fromZone="hand"}={})=>
    fireTriggerRef.current("play",{ sourcePid:ownerPid, subjectCard:card, fromZone, paid, manaTapped });
  firePlayRef.current=firePlay;
  fireShieldTriggersRef.current=fireShieldTriggers;
  attackingUidRef.current=attackingUid;

  // 唱えた後の行き先の置換（「自分の墓地から呪文を唱えた後、墓地のかわりに山札の下に置く」）。
  // いったん墓地に置いてから移し替える形で実装する。
  // 置換なので必ず例外処理で中止できるようにモーダルを挟む（§0）。
  // 呪文を解決しきった時の後始末。ここで初めてカードがゾーンに入る。
  //   チャージャー → マナゾーン（タップして置く）
  //   それ以外     → 墓地。そのうえで spellAfterCast の置換を聞く
  const finishCast=({pid,card,face,fromZone,to,afterCast,afterCastSource})=>{
    const setSelf=pid==="p1"?setP1:setP2;
    if(to==="mana"){
      setSelf(s=>({...s,mana:[...s.mana,{...card,tapped:true,side:undefined}]}));
      addLog(`${pid.toUpperCase()}: 唱え終えた「${(face||card).name}」をマナゾーンへ（チャージャー）`);
      return;
    }
    // 置換が効くかどうかは「墓地に置こうとする」この時点の盤面で決まる（総合ルール604.2）。
    // 置いた後に stateRef を読み直すと反映前の写しを見てしまうので、ここで先に判定しておく。
    // 候補は2種類 ―
    //   ① 唱えた効果自身に付いている一度きりの置換（「そうしたら、唱えた後、〜に加える」）
    //   ② バトルゾーン／表向きシールドにある継続能力 spellAfterCast
    // 同じイベントを置換するので、複数あればプレイヤーが1つだけ選ぶ（→ offerSpellAfterCast）
    const opts=[];
    if(afterCast) opts.push({card:afterCastSource,rule:afterCast});
    opts.push(...findSpellAfterCastAll(stateRef.current[pid],face||card,fromZone));
    setSelf(s=>({...s,grave:[...s.grave,{...card,tapped:false,faceUp:false,side:undefined}]}));
    if(opts.length) setTimeout(()=>offerSpellAfterCastRef.current(pid,face||card,opts),0);
  };
  const finishCastRef=useRef();
  finishCastRef.current=finishCast;

  // 唱え終えた呪文の行き先の置換を提示する。opts は候補の配列。
  // 同じイベントを置換する効果が複数ある時、DMでは**1つだけ選んでそれだけを適用**する
  // （選ばなかった置換は起きない）ので、2つ以上あれば選択式のモーダルにする。
  const offerSpellAfterCast=(pid,card,opts)=>{
    if(!opts?.length) return;
    const setSelf=pid==="p1"?setP1:setP2;
    const zoneOf=o=>{const t=o.rule.to||"deckBottom";return SPELL_AFTER_CAST_LABELS[t]||t;};
    const apply=(o)=>{
      const to=o.rule.to||"deckBottom";
      setSelf(s=>{
        const target=s.grave.find(c=>c.uid===card.uid);
        if(!target) return s;
        const grave=s.grave.filter(c=>c.uid!==card.uid);
        const moved={...target,tapped:false,faceUp:false,side:undefined};
        if(to==="deckBottom") return {...s,grave,deck:[...s.deck,moved]};
        if(to==="deckTop")    return {...s,grave,deck:[moved,...s.deck]};
        if(to==="hand")       return {...s,grave,hand:[...s.hand,moved]};
        if(to==="mana")       return {...s,grave,mana:[...s.mana,{...moved,tapped:true}]};
        if(to==="shield")     return {...s,grave,shields:[...s.shields,moved],shieldAddedThisTurn:true};
        return s;
      });
      addLog(`[置換] ${pid}: 「${card.name}」は墓地のかわりに${zoneOf(o)}へ（${o.card?.name||"効果"}）`);
      if(to==="shield") setTimeout(()=>putShieldsRef.current(pid,[card]),0);
    };
    const cancel=()=>{setReplacementModal(null);addLog(`[置換] ${pid}: 例外処理で中止（「${card.name}」は墓地のまま）`);};
    if(opts.length===1){
      const o=opts[0];
      setReplacementModal({
        title:"置換効果",
        card:o.card,
        message:`「${o.card?.name||"効果"}」により、唱え終えた「${card.name}」を墓地のかわりに${zoneOf(o)}へ置きます。`,
        applyLabel:`${zoneOf(o)}へ置く`,
        onApply:()=>{setReplacementModal(null);apply(o);},
        onCancel:cancel,
      });
      return;
    }
    setReplacementModal({
      title:"置換効果（1つ選ぶ）",
      card,
      message:`唱え終えた「${card.name}」の行き先を置換する効果が${opts.length}つあります。\n適用するものを1つ選んでください。`,
      options:opts.map(o=>({label:`「${o.card?.name||"効果"}」… 墓地のかわりに${zoneOf(o)}へ`})),
      onApply:(i)=>{setReplacementModal(null);apply(opts[i]);},
      onCancel:cancel,
    });
  };
  offerSpellAfterCastRef.current=offerSpellAfterCast;

  // 宣言型プレイ（鬼エンド / D・D・D / 革命チェンジ …）。
  // 条件を満たすカードがあれば pending へ積み、リゾルバに順番を任せる。
  // 「〜してもよい」なので必ず見送れる。一覧は**この時点の盤面で1度だけ**作り、
  // 解決の途中で手札が増えても足さない（宣言の窓は一度きり）。
  const offerHandPlays=(event,ev)=>{
    // 宣言の窓は1回の攻撃につき一度だけ。入れ替え／重ねた後の再発火では聞き直さない
    // （→ fireAttackTriggers の swapped）
    if(ev.noHandPlays) return;
    // ニンジャ・ストライクの「その攻撃中に使っていないこと」は進行の状態なので、ここで載せる
    const ev2={...ev,ninjaUsed:ninjaUsedThisAttackRef.current};
    ["p1","p2"].forEach(pid=>{
      const oPid=pid==="p1"?"p2":"p1";
      const plays=findHandPlays(stateRef.current[pid],stateRef.current[oPid],event,ev2,pid);
      // priority 2 = 誘発（0/1）より後。先に誘発を解決しきってから「使うかどうか」を聞く。
      // （プレイした後に再提示するので、これが先に来ると誘発が後回しになり続けてしまう）
      if(plays.length) enqueueEffectRef.current({
        kind:"handPlay", effect:{ label:"手札からのプレイ" }, ownerPid:pid,
        sourceName:handPlayLabel(plays[0].kind), priority:2,
        plays:plays.map(p=>({...p,card:{...p.card}})), srcEvent:{event,ev:ev2},
      });
    });
  };
  // 実際に手札からプレイする。コストは支払い済みの前提（払う場合は先に ManaPayModal を通す）。
  // play は { card, kind, cost?, face? }。ツインパクトを呪文面で実行する時だけ face が付き、
  // 「何を実行するか」は face、「どのカードを手札から動かすか」は card で見る。
  const playFromHandDeclared=(pid,play,srcEvent,paidManaUids)=>{
    const {card,kind}=play;
    // 宣言した時点では使えても、解決までの間に使えなくなっていることがある。
    // シールドを2枚ブレイクして2枚ともクリーチャーの S・トリガーを宣言した場合、
    // 1枚目が出た時点で「各ターン1体」の枠を使い切っているので2枚目は出せない。
    // 宣言はまとめて、解決は1枚ずつなので、ここでもう一度見る
    {
      const face0=play.face||card;
      const from=play.fromZone||"hand";
      const stop=isCreatureSide(face0)
        ? creaturePutDeny(stateRef.current,pid,from,card)
        : spellDenyReason(face0,stateRef.current[pid],stateRef.current[pid==="p1"?"p2":"p1"]);
      if(stop){ addLog(`[${handPlayLabel(kind)}] ${pid}: ${stop}（中止）`); return; }
    }
    // 革命チェンジは「出す」のではなく攻撃クリーチャーとの入れ替えなので、専用の処理へ回す。
    // 攻撃先（intent）は攻撃宣言の時に預けてあるものを使う
    if(kind==="revolutionChange"||kind==="invasion"||kind==="jCrime"){
      // どれも「攻撃中のクリーチャーに対して割り込む」ので、攻撃先は
      // 攻撃宣言の時に預けてあるものを使う。攻撃クリーチャーは**今の盤面**で引き直す
      //（先に別の侵略が重なっていることがあるため）
      const atkUid=srcEvent?.ev?.subjectCard?.uid;
      const intent=pendingAttackRef.current?.intent;
      const label2=handPlayLabel(kind);
      // 侵略は「重なった結果いま攻撃しているクリーチャー」に重ねるので attackingUid を優先する
      const curUid=kind==="invasion"?(attackingUidRef.current||atkUid):atkUid;
      const attacker=stateRef.current[pid].battle.find(c=>c.uid===curUid);
      if(!attacker||!intent){ addLog(`[${label2}] ${pid}: 攻撃中のクリーチャーがいないため中止`); return; }
      if(kind==="invasion"){
        // 宣言の後に別の侵略が先に重なって、進化条件を満たさなくなっていたらキャンセル。
        // 「侵略の条件」だけ満たさなくなった場合はそのまま重ねられる（宣言に要るだけなので）
        if(!invasionCanStack(card,attacker)){
          addLog(`[侵略] ${pid}: 「${attacker.name}」は進化条件を満たさないので「${card.name}」を重ねられない（キャンセル）`);
          return;
        }
        handleInvasionExec(card,attacker,intent);
        return;
      }
      if(kind==="jCrime"){ handleJCrimeExec(card,attacker,intent); return; }
      handleRevChangeExec(card,attacker,intent);
      return;
    }
    // ここから下は入れ替え（革命チェンジ・侵略・Jクライム）ではない＝実行にあたる宣言型プレイ。
    // S・トリガー／鬼エンド／D・D・D／アタック・チャンス／ニンジャ・ストライクがここを通る
    const face=play.face||card;
    const setSelf=pid==="p1"?setP1:setP2;
    const isCreature=isCreatureSide(face);
    const civ=Array.isArray(face.civ)?face.civ[0]:face.civ;
    const label=handPlayLabel(kind);
    // ここでコストを払うのは D・D・D だけ。支払う＝必ずマナをタップするので、この枠組みでは
    // paid と manaTapped が一致する（コスト0の D・D・D は無いため）
    const manaTapped=paidManaUids?.length||0;
    const paid=manaTapped>0;
    addLog(`[${label}] ${pid}: 「${face.name}」を${paid?"コストを支払って":"コストを支払わずに"}${isCreature?"召喚":"唱える"}`);
    showCutIn({title:`${label}！`,cardName:face.name,civ});
    const payMana=st=>paid?tapManaByUids(st.mana,paidManaUids):st.mana;
    // ニンジャ・ストライクは「その攻撃中に1度だけ」使える。使ったので印を付ける
    if(kind==="ninjaStrike") ninjaUsedThisAttackRef.current=true;
    if(isCreature){
      // 進化元は state を見て取り除くので、setSelf の更新関数の中で組み立てる
      const spec=evolutionSpec(card);
      const put=withJustDiver({...card,tapped:false,enteredThisTurn:true,summonedThisTurn:!hasKeyword(card,"speedAttacker")});
      setSelf(s=>{
        const {state:st,bases}=stackEvolutionBases(s,spec||{zone:"bz"},play.evolutionBaseUids);
        return {...st,hand:st.hand.filter(c=>c.uid!==card.uid),mana:payMana(st),
          battle:[...st.battle,carryUpBaseBuffs({...put,evolutionBase:bases},bases)]};
      });
      maybeFlagCantAttack([put.uid],setSelf,stateRef.current[pid==="p1"?"p2":"p1"].battle);
      // ニンジャ・ストライク:「そのターンの終わりに、このシノビを自分の山札の一番下に置く」。
      // 予約しておいて endOfTurnResolution で処理する（pendingRevive と同じ流儀）
      if(kind==="ninjaStrike"){
        setSelf(s=>({...s,pendingDeckBottom:[...(s.pendingDeckBottom||[]),put.uid]}));
        addLog(`[${label}] ${pid}: 「${face.name}」はこのターンの終わりに山札の一番下へ（予約）`);
      }
      // cip は triggers なので fireTrigger が拾う。
      // 支払うのは D・D・D だけで、鬼エンド / S・トリガー / アタック・チャンス /
      // ニンジャ・ストライクは「コストを支払わずに」なので paid:false になる
      setTimeout(()=>putCreatureBzRef.current(pid, put, "summon", { paid, manaTapped }), 0);
    }else{
      // 唱えている間はどのゾーンにも置かない。手札から取り除くだけにして、
      // 解決しきった時に墓地（チャージャーならマナ）へ置く
      const isCharger=face.keywords?.includes("charger");
      setSelf(s=>({...s,hand:s.hand.filter(c=>c.uid!==card.uid),mana:payMana(s)}));
      const main=spellMainEffect(face);
      const afterId=main?enqueueEffect({kind:"spell",effect:main,ownerPid:pid,srcCard:face,sourceName:face.name}):null;
      queueSpellAfterCast({pid,card,face,fromZone:"hand",to:isCharger?"mana":"grave",afterId});
      setTimeout(()=>fireTriggerRef.current("castSpell", { sourcePid:pid, subjectCard:card, fromZone:"hand", method:"cast", paid, manaTapped }), 0);
    }
    setTimeout(()=>firePlayRef.current(pid,card,{ paid, manaTapped, fromZone:play.fromZone||"hand" }), 0);
    // 宣言した残りは pending に積んであるので、リゾルバが改めて選ばせる
  };
  // モーダルで「プレイする」を押した時。宣言したぶんを1枚ずつ pending に積む。
  // ここでは順番を決めない。1枚解決するたびに、その間に誘発した能力と一緒に並べ直して選ぶ
  const handleHandPlay=(picks)=>{
    const {pid,srcEvent}=handPlayModal;
    setHandPlayModal(null);
    const plays=Array.isArray(picks)?picks:[picks];
    if(!plays.length) return;
    plays.forEach(play=>{
      const face=play.face||play.card;
      const how=play.cost?`コスト${play.cost.cost}を支払って`:"コストを支払わずに";
      // priority は既定（ターンプレイヤー=0 / 非ターンプレイヤー=1）に任せる。
      // 宣言そのものは priority 2 で最後に聞くが、宣言した後の1枚1枚は普通の能力と同じ扱いで、
      // 解決の途中で誘発した cip などと同じ一覧に並ぶ
      enqueueEffect({
        kind:"handPlayOne", ownerPid:pid, play, srcEvent,
        srcCard:face, sourceName:handPlayLabel(play.kind), onceLabel:handPlayLabel(play.kind),
        effect:{ label:`${how}${isCreatureSide(face)?"召喚する":"唱える"}` },
      });
    });
  };
  // 1枚ぶんを実際に始める。
  // 進化元を選ぶカード（NEO進化を含む）は先に進化元を決めてから、コストの支払いへ進む
  const beginHandPlay=(pid,play,srcEvent)=>{
    const spec=evolutionSpec(play.face||play.card);
    // 前の1枚の効果でそのゾーンから動いていることがあるので、実行の直前に確かめる
    const fromZone=play.fromZone||"hand";
    if(!stateRef.current[pid][fromZone].some(c=>c.uid===play.card.uid)){
      addLog(`[${handPlayLabel(play.kind)}] 「${play.card.name}」は${ZONE_LABELS[fromZone]||fromZone}にないので実行できない`);
      return;
    }
    if(spec&&!play.evolutionBaseUids){
      const st=stateRef.current[pid];
      const candidates=evolutionCandidates(play.card,st);
      // NEO は重ねずにも出せるので候補0でも聞く。通常の進化は候補が無ければ出せない
      if(candidates.length||spec.neo){ setHandPlayEvoModal({pid,srcEvent,play,spec,candidates}); return; }
      addLog(`[${handPlayLabel(play.kind)}] 進化元がいないので「${play.card.name}」は出せない`);
      return;
    }
    continueHandPlay(pid,play,srcEvent);
  };
  beginHandPlayRef.current=beginHandPlay;
  const continueHandPlay=(pid,play,srcEvent)=>{
    if(!play.cost){ playFromHandDeclared(pid,play,srcEvent,null); return; }
    // 代替コストと同じ手口: コストと文明を差し替えた仮カードを支払いUIに渡す
    setHandPlayPayModal({ pid, srcEvent, play,
      payCard:{...play.card, cost:play.cost.cost, civ:play.cost.civs||play.card.civ} });
  };

  // 起動型能力（activated）: 自分のバトルゾーン＋表向きシールドから、今使えるものを集める
  const collectActivated=(pid)=>{
    const st=stateRef.current[pid];
    if(!st) return [];
    const out=[];
    [...st.battle, ...st.shields.filter(c=>c.faceUp)].forEach(card=>{
      getCardActivated(card).forEach((ab,i)=>{
        const key=`${card.uid}#a${i}`;
        if(isAbilityUsed(ab,key)) return;
        const timing=ab.timing||"ownTurn";
        if(timing==="ownTurn"&&pid!==active) return;
        if(ab.condition&&!checkGrantCondition(ab.condition,st,card,stateRef.current[pid==="p1"?"p2":"p1"])) return;
        out.push({ key, pid, card, ability:ab, fromSsx: !(card.activated||[]).includes(ab) });
      });
    });
    return out;
  };
  const handleUseActivated=(entry)=>{
    setActivatedModal(null);
    const {card,ability,key,pid}=entry;
    addLog(`${pid}: ${card.name} の能力を発動（${ability.label||""}）`);
    enqueueEffect({ kind:"activated", effect:ability, ownerPid:pid, srcCard:{...card}, sourceName:card.name, onceKey:key,
      onceLabel: ability.oncePerGame?"ゲーム中に一度":ability.oncePerTurn?"各ターンに一度":null });
  };

  // シールドが離れたことの検出：Zラッシュは「いつ」「誰のシールドが」「どこに」離れても成立する
  // 状況起因処理なので、離脱の経路ごとに発火させるのではなくシールドゾーンの中身そのものを監視し、
  // 前回いた uid が消えたことをもって「離れた」と判定する。
  // （ブレイク／効果／エスケープ／置換で墓地行きなど、経路と行き先を問わず一律に拾える。
  //   タップやめくりで配列が作り直されても uid は変わらないので誤検出しない）
  const shieldUidsRef=useRef(null);
  useEffect(()=>{
    // 「どのカードが離れたか」を誘発に渡せるよう、uid だけでなくカードの実体を控える
    const toMap=list=>new Map(list.map(c=>[c.uid,c]));
    const next={ p1: toMap(p1.shields), p2: toMap(p2.shields) };
    const prev=shieldUidsRef.current;
    shieldUidsRef.current=next;
    if(!prev) return;   // 初期配置は「離れた」ではない
    if(winner) return;
    // シールドゾーンに置かれるかわりに他ゾーンへ送られたぶんは「置かれなかったこと」なので、
    // 消えたように見えても「離れた」ではない
    const replaced=shieldAddReplacedRef.current;
    const leftCards=Object.fromEntries(["p1","p2"].map(pid=>
      [pid,[...prev[pid].values()].filter(c=>!next[pid].has(c.uid)&&!replaced.has(c.uid))]));
    const leftPids=["p1","p2"].filter(pid=>leftCards[pid].length);
    [...replaced].forEach(uid=>{ if(!next.p1.has(uid)&&!next.p2.has(uid)) replaced.delete(uid); });
    if(!leftPids.length) return;
    // Zラッシュ：誰のシールドが離れても、バトルゾーンにいる全てのZラッシュが解放される
    const released=[];
    for(const pid of ["p1","p2"]){
      const st=stateRef.current[pid];
      const zs=(st.battle||[]).filter(c=>hasKeyword(c,"zRush")&&!c.hyperMode);
      if(!zs.length) continue;
      released.push(...zs);
      (pid==="p1"?setP1:setP2)(s=>({...s,battle:s.battle.map(c=>hasKeyword(c,"zRush")&&!c.hyperMode?{...c,hyperMode:true}:c)}));
    }
    if(released.length>0){
      const who=leftPids.map(x=>x.toUpperCase()).join("・");
      released.forEach(c=>addLog(`[ZR] Zラッシュ: ${c.name} ハイパーモード解放！（${who} のシールドが離れた）`));
      setHyperModeCutIn(released[0]);
    }
    // 「シールドが離れた時」はシールド1枚ごとの出来事なので、離れた枚数ぶん誘発する。
    // subjectCard を載せているので「**この**シールドが離れた時」（target:"this"）も書ける
    leftPids.forEach(pid=>leftCards[pid].forEach(card=>
      setTimeout(()=>fireTriggerRef.current("shieldLeave",{ sourcePid: pid, subjectCard: card }),0)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[p1.shields,p2.shields,winner]);

  // サイキック・クリーチャーは、対戦中はバトルゾーンか超次元ゾーンのどちらかにしか存在できない。
  // 破壊・マナ送り・バウンス・シールド送り・山札送りなど**どの経路で離れても**、
  // 一旦その行き先に置かれてから、すぐ超次元ゾーンへ移動する。
  // これは置換ではなく**ルール上の優先処理**なので、例外処理で中止できる形にはしない。
  //
  // 離脱の経路が多すぎて1か所に差し込めないので、シールドゾーンの監視と同じ流儀の
  // 状況起因処理にしてある。「一旦その行き先に置かれる」のが先なので、
  // leave/destroyed の誘発も「山札の下に置かれたこと自体は有効」という裁定も自然に満たせる。
  useEffect(()=>{
    if(winner) return;
    ["p1","p2"].forEach(pid=>{
      const { returned }=returnPsychicsHome(pid==="p1"?p1:p2);
      if(!returned.length) return;
      (pid==="p1"?setP1:setP2)(s=>returnPsychicsHome(s).state);
      returned.forEach(c=>addLog(`${pid.toUpperCase()}: ${c.name} は超次元ゾーンに戻った`));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[p1.grave,p1.mana,p1.hand,p1.shields,p1.deck,p2.grave,p2.mana,p2.hand,p2.shields,p2.deck,winner]);

  const handleTemplateChoose=(tplIdx)=>{
    if(!templateChoiceModal)return;
    const {templates,ownerPid,srcCard,count}=templateChoiceModal;
    const tpl=templates[tplIdx];
    setTemplateChoiceModal(count>1?{...templateChoiceModal,count:count-1}:null);
    // 選んだテンプレートの effects を現在の解決として実行（chooseTimes の継続。アイドル時のみ表示されるため直接 set）
    setActiveSteps({ steps: tpl.effects, stepIdx: 0, ownerPid, srcCard, context: { srcCardUid: srcCard?.uid, vars: {} } });
  };

  // 「次のうちいずれか1つを選ぶ」（chooseMode）。chooseTimes と違って効果の途中に置けるので、
  // 選んだテンプレートの effects を「いま解決している steps のこの位置」に差し込んで続きを解決する。
  // 変数（ctx.vars）はそのまま引き継がれるので、選択の前後で控えた値を使い回せる。
  const advanceModeStep=(inserted)=>{
    const cur=activeStepsRef.current;
    if(!cur) return;
    const steps=[...cur.steps.slice(0,cur.stepIdx+1),...inserted,...cur.steps.slice(cur.stepIdx+1)];
    const nextIdx=cur.stepIdx+1;
    setActiveSteps(nextIdx>=steps.length?null:{...cur,steps,stepIdx:nextIdx});
  };
  const handleModeChoose=(tplIdx)=>{
    const cur=activeStepsRef.current;
    const tpl=cur?.steps?.[cur.stepIdx]?.templates?.[tplIdx];
    if(!tpl) return;
    addLog(`${cur.ownerPid.toUpperCase()}: 「${tpl.label}」を選んだ`);
    advanceModeStep(tpl.effects||[]);
  };
  const handleModeAbandon=()=>{
    addLog("[例外処理] どれも選ばなかった");
    advanceModeStep([]);
  };

  // 相手の常時能力(reactivePassive)を考慮し、新たにBZに出たクリーチャーへcantAttackUntilMyTurnを付与
  const maybeFlagCantAttack=(newUids,setSelf,opponentBattle)=>{
    if(!opponentBattle.some(c=>c.reactivePassive?.type==="cantAttackUntilControllerTurn"))return;
    setSelf(s=>({...s,battle:s.battle.map(c=>newUids.includes(c.uid)?{...c,cantAttackUntilMyTurn:true}:c)}));
    addLog(`[反応] 相手の常時能力により、出たクリーチャーは次の自分のターンまで攻撃できない`);
  };

  // 先行1ターン目はドロー不要（マナチャージから開始）
  const isFirstTurn = turn===1 && active==="p1";

  // ライブラリアウト（LO）: DMでは「山札が0枚になった瞬間」に敗北が成立する（引こうとした時ではない）。
  // 状態起因処理なので、ドローに限らず山札が減るあらゆる操作の後に判定する。
  // 「かわりに勝つ」等の置換があれば §0 のとおり必ず例外処理で中止できる形で提示する。
  const resolveDeckOutLoss=(pid)=>{
    const lose=()=>{
      addLog(`${pid}: 山札が0枚になった（ライブラリアウト）ため敗北`);
      setWinReason("deckout");
      setWinner(pid==="p1"?"P2":"P1");
    };
    const rep=findLoseReplacement(stateRef.current[pid],"deckOut");
    if(!rep){ lose(); return; }
    setReplacementModal({
      title: "敗北の置換（置換効果）",
      card: rep.card,
      message: `${pid.toUpperCase()} は山札が0枚になり、ゲームに負けます。\nかわりに「${rep.card.name}」の能力でゲームに勝ちます。`,
      applyLabel: "かわりに勝つ（EXWIN）",
      cancelLabel: "例外処理で中止（通常どおり敗北）",
      onApply: () => {
        setReplacementModal(null);
        addLog(`[EXWIN] ${rep.card.name}: 敗北するかわりに ${pid.toUpperCase()} の勝利！`);
        setWinReason("exwin");
        setWinner(pid.toUpperCase());
      },
      onCancel: () => { setReplacementModal(null); lose(); },
    });
  };
  // 山札が0枚になった瞬間に判定する。誘発能力(setTimeout)より先に走るので、状態起因処理が優先される。
  const deckOutRef=useRef(null);
  useEffect(()=>{
    if(winner) return;
    const pid=["p1","p2"].find(x=>(x==="p1"?p1:p2).deck.length===0);
    if(!pid){ deckOutRef.current=null; return; }
    if(deckOutRef.current===pid) return; // 解決中/解決済み（置換モーダルを出している間の再入を防ぐ）
    deckOutRef.current=pid;
    resolveDeckOutLoss(pid);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[p1.deck.length,p2.deck.length,winner]);

  const handleDraw=()=>{
    if(drewThisTurn)return;
    if(activeState.deck.length===0)return; // 0枚ならLOで既に決着している
    const[card,...rest]=activeState.deck;
    setActiveState(s=>({...s,hand:[...s.hand,{...card,tapped:false}],deck:rest}));
    setDrewThisTurn(true);addLog(`${active}: ${card.name} ドロー`);setMessage(`${active}: マナチャージorプレイ`);
    setTimeout(()=>fireTrigger("draw",{sourcePid:active,lastCard:rest.length===0}),0);
  };
  const handleChargeMana=idx=>{if(chargedThisTurn)return;const card=activeState.hand[idx];const isMulti=Array.isArray(card.civ)&&card.civ.length>=2;setActiveState(s=>({...s,hand:s.hand.filter((_,i)=>i!==idx),mana:[...s.mana,{...card,tapped:isMulti}]}));setChargedThisTurn(true);addLog(`${active}: ${card.name}→マナ${isMulti?" (タップ)":""}`);};
  // fromZone: "hand"(通常) / "grave" / "mana"。墓地・マナからの召喚は summonFrom 系の許可が必要（PlayerBoard 側で判定済み）。
  // permKey が来た場合、その許可の使用回数を1つ消費する。
  // recycle: 墓地の呪文をリサイクル・コストで唱える（PlayerBoard 側で支払い済みの判定を通っている）
  // paid: コストを支払ったプレイか。G・ゼロ / freeCast だけが false。
  //   コスト0のカードを普通にプレイするのは「0を支払った」なので true（タップしたマナの枚数では
  //   区別が付かないので、呼び出し側から明示してもらう）
  const handlePlayCard=(idx,selectedManaUids,twinpactSide=null,evolutionBaseUids=null,fromZone="hand",permKey=null,recycle=false,paid=true)=>{
    const srcZone=fromZone==="hand"?activeState.hand:fromZone==="grave"?activeState.grave:activeState.mana;
    const card=srcZone[idx];
    if(!card) return true;
    const isSpell=card.type==="spell"||(card.type==="twinpact"&&twinpactSide==="spell");
    // 墓地・マナから「召喚」できるのはクリーチャーだけ。呪文はリサイクルの時だけ墓地から唱えられる
    const isRecycleCast=recycle&&fromZone==="grave"&&!!recycleSpecFor(card);
    if(fromZone!=="hand"&&(isSpell||card.type==="castle")&&!isRecycleCast){addLog(`${active}: ${card.name} は召喚できない`);return true;}
    // 呪文を唱えられない（ラフルル・ラブ等）。面が確定しているのでここで弾ける
    if(isSpell){
      const deny=spellDenyReason({...card,...(twinpactSide==="spell"?card.spellSide:{}),side:"spell"},activeState,otherState);
      if(deny){addLog(`${active}: ${deny}`);setMessage(deny);return false;}
    }
    // 実際にタップしたマナゾーンのカードの枚数。paid とは別の軸で、コスト0のカードや
    // 軽減でコストが0になったカードを普通にプレイすると paid:true / manaTapped:0 になる
    const manaTapped=selectedManaUids?.length||0;
    let newMana=tapManaByUids(activeState.mana,selectedManaUids);
    let newHand=activeState.hand;
    let newGrave=activeState.grave;
    if(fromZone==="hand") newHand=activeState.hand.filter((_,i)=>i!==idx);
    else if(fromZone==="grave") newGrave=activeState.grave.filter((_,i)=>i!==idx);
    else if(fromZone==="mana") newMana=newMana.filter(c=>c.uid!==card.uid);
    const isCastle=card.type==="castle";
    const effectiveSide=twinpactSide==="spell"?card.spellSide:card;
    // クリーチャーは putDeny（出せない）の後ろで数える。それ以外は中止されないのでここで数える
    if(permKey&&!isCreatureSide(card)) setSummonUsed(u=>({...u,[permKey]:(u[permKey]||0)+1}));
    if(isCastle){
      // G城: 表向きの新しいシールドとしてシールドゾーンへ
      const newShields=[...activeState.shields,{...card,tapped:false,faceUp:true}];
      setActiveState(s=>({...s,hand:newHand,mana:newMana,shields:newShields,shieldAddedThisTurn:true}));
      addLog(`${active}: 城「${card.name}」を表向きでシールド化`);
      showCutIn({title:"城！",cardName:card.name,civ:Array.isArray(card.civ)?card.civ[0]:card.civ});
      // 城はシールドゾーンに置かれるので creaturePutBz の経路を通らない。自分自身の「出た時」だけ積む
      selfPutTriggers(card).forEach(tr=>triggerEffect(tr,active,{...activeState,hand:newHand,mana:newMana,shields:newShields},setActiveState,otherState,setOtherState,card.name,{...card}));
      setTimeout(()=>putShieldsRef.current(active,[card]),0);
    }else if(!isSpell){
      // クリーチャー or タマシード（どちらもバトルゾーンへ。タマシードは攻撃不可・パワー無し）
      // #3 常在型: 相手の「クリーチャーを出せない」常在型を解決に先んじて適用（枠組み・現状該当カード無し）
      const isCre=isCreatureSide(card);
      const putDeny=isCre?creaturePutDeny(stateRef.current,active,fromZone,card):null;
      if(putDeny){ addLog(`${active}: ${putDeny}`);setMessage(putDeny);return true; }
      // 「そのターンに◯回まで」の消費は、中止されないと決まってから数える
      if(permKey) setSummonUsed(u=>({...u,[permKey]:(u[permKey]||0)+1}));
      const isSpeed=effectiveSide.keywords?.includes("speedAttacker");
      // クリーチャー側でプレイされたツインパクトもクリーチャーとして扱う（召喚酔い・出た時の誘発）
      const isCreature=isCreatureSide(card);
      // 進化元は「バトルゾーンに出た」ことにならないので、battle を経由せず evolutionBase へ直接積む。
      // 進化元のゾーンは bz / grave / mana のいずれかで、そのゾーンから取り除かれる。
      const evoRes=stackEvolutionBases({...activeState,grave:newGrave,mana:newMana},
        evolutionSpec(card)||{zone:"bz"},evolutionBaseUids);
      const evoBase=evoRes.bases;
      const battleWithoutBase=evoRes.state.battle;
      newGrave=evoRes.state.grave;
      newMana=evoRes.state.mana;
      // ジャストダイバー: 出た時に「相手に選ばれず、攻撃されない」を次の自分のターンまで付ける。
      // summonedThisTurn は「このターン出た」という事実だけを記録する。進化かどうかで酔うかは
      // isSummoningSick が読み出し時に判定する（NEO は進化元が0枚になると酔いが復活するため）
      const newCreature=carryUpBaseBuffs(withJustDiver({...card,tapped:false,enteredThisTurn:isCreature,summonedThisTurn:isCreature&&!isSpeed,evolutionBase:evoBase}),evoBase);
      const newBattle=[...battleWithoutBase,newCreature];
      setActiveState(s=>({...s,hand:newHand,grave:newGrave,mana:newMana,battle:newBattle}));
      const fromLabel=fromZone==="grave"?"（墓地から）":fromZone==="mana"?"（マナゾーンから）":"";
      const typeLabel=CARD_TYPE_LABELS[card.type]||"カード";
      const freeLabel=paid?"":"（コストを支払わずに）";
      addLog(`${active}: ${card.name}${isCreature?`(${effectiveSide.power||card.power}) ${fromLabel}${freeLabel}召喚！`:`（${typeLabel}）を${freeLabel}出した`}`);
      showCutIn({title:isCreature?"召喚！":`${typeLabel}！`,cardName:card.name,civ:Array.isArray(card.civ)?card.civ[0]:card.civ});
      if(isCreature) maybeFlagCantAttack([newCreature.uid],setActiveState,otherState.battle);
      // 汎用トリガー: クリーチャーが出た時（自分/相手の監視カードへ）。
      // 自分自身の cip も triggers なので、クリーチャーならこれ1本で足りる
      if(isCreature) setTimeout(()=>putCreatureBzRef.current(active, newCreature, "summon", { paid, manaTapped }), 0);
      // タマシード／フィールドは「クリーチャーが出た時」ではないので上の経路を通らない。
      // 自分自身の「出た時」だけを直接積む
      else selfPutTriggers(card).forEach(tr=>triggerEffect(tr,active,{...activeState,hand:newHand,grave:newGrave,mana:newMana,battle:newBattle},setActiveState,otherState,setOtherState,card.name,{...card,uid:newCreature.uid,srcCardUid:newCreature.uid}));
    }else{
      const isCharger=effectiveSide.keywords?.includes("charger");
      // 唱えている間はどのゾーンにも置かない（→ 解決しきったら finishCast が置く）。
      // リサイクルは墓地から唱えるので、墓地から取り除いたことも反映する
      setActiveState(s=>({...s,hand:newHand,mana:newMana,grave:newGrave}));
      const spellName=effectiveSide?.name||card.name;
      addLog(`${active}: 呪文「${spellName}」${paid?"":"（コストを支払わずに）"}${isCharger?"(チャージャー→マナへ)":""}`);
      showCutIn({title:"呪文！",cardName:spellName,civ:Array.isArray(card.civ)?card.civ[0]:card.civ});
      const spellEffect=spellMainEffect(effectiveSide)||spellMainEffect(card);
      // triggerEffect と同じ形で積む（srcCard は元のカード）。id は後始末の待ち合わせに使う
      const afterId=spellEffect
        ?enqueueEffect({kind:"spell",effect:spellEffect,ownerPid:active,srcCard:card,sourceName:spellName})
        :null;
      // リサイクルは「こうして唱えた後、墓地のかわりに山札の下に置く」までがキーワードの定義なので、
      // 一度きりの置換（afterCast）として付ける。他の置換と競合したら1つ選ばせる（§7.22）
      queueSpellAfterCast({pid:active,card,face:effectiveSide||card,fromZone:isRecycleCast?"grave":"hand",
        to:isCharger?"mana":"grave",afterId,
        afterCast:isRecycleCast?{to:"deckBottom"}:null,afterCastSource:isRecycleCast?{...card,name:"リサイクル"}:null});
      // 汎用トリガー: 呪文を唱えた時
      setTimeout(()=>fireTrigger("castSpell", { sourcePid:active, subjectCard:card, fromZone:isRecycleCast?"grave":"hand", method:"cast", paid, manaTapped }), 0);
    }
    // 手札／墓地／マナからの通常プレイ。クリーチャー・呪文・タマシード・フィールド・城を
    // ここ1か所でまとめて拾う（失敗する経路はどれもこの手前で抜けている）
    setTimeout(()=>firePlayRef.current(active,card,{ paid, manaTapped, fromZone:isRecycleCast?"grave":fromZone }), 0);
    return true;
  };
  // 革命チェンジ。攻撃先はすでに決まっているので、入れ替えたクリーチャーが
  // タップしたまま攻撃を引き継ぐ（そのあと新しいクリーチャーで「攻撃する時」が誘発する）
  // 侵略。攻撃クリーチャーの**上に重ねて進化**する（入れ替える革命チェンジとはここが違う）。
  // 重ねたクリーチャーがそのまま攻撃を引き継ぐ。
  const handleInvasionExec=(handCard,attacker,intent)=>{
    // 攻撃クリーチャーとその下のカードが、そのまま進化元になる
    const bases=[attacker,...(attacker.evolutionBase||[])]
      .map(c=>{const m={...c,tapped:false,faceUp:false};delete m.evolutionBase;return m;});
    // 攻撃を引き継ぐのでタップしたまま。進化なので召喚酔いしない
    const put=withJustDiver({...handCard,tapped:true,enteredThisTurn:true,summonedThisTurn:false,evolutionBase:bases});
    const newBattle=activeState.battle.map(c=>c.uid===attacker.uid?put:c);
    setActiveState(s=>({...s,battle:newBattle,hand:s.hand.filter(c=>c.uid!==handCard.uid)}));
    addLog(`[侵略] ${attacker.name} の上に「${handCard.name}」を重ねた（攻撃継続）`);
    maybeFlagCantAttack([handCard.uid],setActiveState,otherState.battle);
    // 重ねて出たので cip は誘発する（進化と同じ）。ただし method は "put"：
    // 侵略は「重ねて出す」であって召喚ではないので、「実行した」ことにはならない
    setTimeout(()=>putCreatureBzRef.current(active,put,"put"),0);
    setAttackingUid(handCard.uid);
    // 重ねた後のクリーチャーで「攻撃する時」が誘発する。攻撃の回数と、
    // 宣言型プレイはこの攻撃で既に済んでいる（→ swapped）
    fireAttackTriggers(newBattle.find(c=>c.uid===handCard.uid),intent,{ swapped:true });
  };
  // 攻撃クリーチャーとの入れ替え。革命チェンジは手札と、Jクライムは墓地と入れ替える。
  // 違うのは「入れ替える相手がどこから来て、攻撃クリーチャーがどこへ行くか」だけなので、
  // ゾーンを引数で受けて1本にまとめてある。
  const handleSwapExec=({zone,kind,newCard,attacker,intent,onSwapped})=>{
    const put=withJustDiver({...newCard,tapped:true,enteredThisTurn:true,summonedThisTurn:false});
    const newBattle=activeState.battle.map(c=>c.uid===attacker.uid?put:c);
    // 入れ替えたクリーチャーは「それを構成するカードすべて」がそのゾーンへ移る。
    // 進化クリーチャーなら下のカードも一緒に（下のカードを消滅させない）
    const moved=[attacker,...(attacker.evolutionBase||[])]
      .map(c=>{const m={...c,tapped:false,hyperMode:false,cantAttackThisTurn:false,enteredThisTurn:false,summonedThisTurn:false,faceUp:false};delete m.evolutionBase;return m;});
    setActiveState(s=>({
      ...s,
      battle:newBattle,
      [zone]:s[zone].filter(c=>c.uid!==newCard.uid).concat(moved),
    }));
    addLog(`[${handPlayLabel(kind)}] ${attacker.name} → ${newCard.name}（攻撃継続）`);
    maybeFlagCantAttack([newCard.uid],setActiveState,otherState.battle);
    // 入れ替わって出たクリーチャーの「出た時」。入れ替えなのでコストは支払わない（paid は既定の false）。
    // method は "put"：入れ替えは召喚ではないので、「実行した」ことにはならない
    setTimeout(()=>putCreatureBzRef.current(active,put,"put"),0);
    onSwapped?.(newBattle);
    setAttackingUid(newCard.uid);
    // 入れ替わった後のクリーチャーで「攻撃する時」が誘発する。
    // 攻撃の回数と、宣言型プレイはこの攻撃で既に済んでいる（→ swapped）
    fireAttackTriggers(newBattle.find(c=>c.uid===newCard.uid),intent,{ swapped:true });
  };
  const handleRevChangeExec=(handCard,attacker,intent)=>{
    handleSwapExec({zone:"hand",kind:"revolutionChange",newCard:handCard,attacker,intent,
      onSwapped:newBattle=>{
        // ファイナル革命は「革命チェンジして出た時」の能力なので、入れ替えの共通処理には置かない
        if(handCard.name==="蒼き団長 ドギラゴン剣"&&!usedFinalRevThisTurn) setFinalRevModal(true);
        else if(handCard.finalRevolution&&!usedFinalRevThisTurn){
          setUsedFinalRevThisTurn(true);
          triggerEffect(handCard.finalRevolution,active,{...activeState,battle:newBattle},setActiveState,otherState,setOtherState,handCard.name,handCard);
        }
      }});
  };
  // Jクライム。攻撃クリーチャーを墓地に置き、かわりに墓地のクリーチャーが攻撃を引き継ぐ
  const handleJCrimeExec=(graveCard,attacker,intent)=>{
    handleSwapExec({zone:"grave",kind:"jCrime",newCard:graveCard,attacker,intent});
  };
  const handleFinalRevConfirm=selected=>{
    setUsedFinalRevThisTurn(true);
    setFinalRevModal(false);
    if(selected.length===0) return;
    const handUids=selected.filter(x=>x.from==="hand").map(x=>x.uid);
    const manaUids=selected.filter(x=>x.from==="mana").map(x=>x.uid);
    const fromHand=activeState.hand.filter(c=>handUids.includes(c.uid));
    const fromMana=activeState.mana.filter(c=>manaUids.includes(c.uid));
    // ファイナル革命で出したクリーチャーも召喚酔いする
    const newCards=[...fromHand,...fromMana].map(c=>withJustDiver({ ...c, tapped: false, enteredThisTurn: true, summonedThisTurn: true }));
    setActiveState(s=>({...s,hand:s.hand.filter(c=>!handUids.includes(c.uid)),mana:s.mana.filter(c=>!manaUids.includes(c.uid)),battle:[...s.battle,...newCards]}));
    addLog(`[FINAL] ファイナル革命！${selected.length}枚をバトルゾーンへ`);
    maybeFlagCantAttack(newCards.map(c=>c.uid),setActiveState,otherState.battle);
    // ここも「出た時」の入口を通す。cip が誘発し、出る時の置換（replaceEnter）も効く
    newCards.forEach(c=>setTimeout(()=>putCreatureBzRef.current(active,c,"put"),0));
  };
  // 攻撃の流れ:
  //   [ATTACK] ここは「誰で攻撃するか」を決めるだけ。タップも誘発もしない
  //     → 攻撃先を指定 → declareAttackTarget（ここが攻撃宣言）
  //        ① 攻撃クリーチャーをタップ
  //        ② 革命チェンジの確認（入れ替わっても攻撃先は引き継ぐ）
  //        ③ 「攻撃する時」の誘発（アタックトリガー / D・D・D / 鬼エンド）
  //        ④ 解決しきるのを待つ（pendingAttack をリゾルバのアイドルで拾う）
  //        ⑤ ブロッカー・ガードマンの確認 → ⑥ バトル / プレイヤーへの攻撃
  //
  // 攻撃先は「クリーチャー」か「プレイヤー」の2つだけ。シールドは
  // 「プレイヤーへの攻撃を代わりに受けている」ものなので、シールドへの攻撃と
  // ダイレクトアタックは分けない。違いはシールドがあるかどうかだけで、
  // それは⑥（シールドが離れるタイミング）で数え直して決める。
  const handleStartAttack=uid=>{
    setAttackingUid(uid);
    setMessage("攻撃対象を選択");
  };
  const ATTACK_INTENT_LABEL={ creature:"クリーチャー", player:"プレイヤー" };
  // 攻撃先が決まった＝攻撃宣言。タップして、革命チェンジ → 誘発 の順に進む
  const declareAttackTarget=(intent)=>{
    const attacker=activeState.battle.find(c=>c.uid===attackingUid);
    if(!attacker) return;
    // 「攻撃できない」（denyAttackBlock / limitAttackBlock）。詳細パネルの ATTACK ボタンでも
    // 弾いているが、進行ロジック側でも見ておく（ブロック側は readyDefenders で先に外している）
    const denied=attackBlockReason(attacker,activeState,"attack");
    if(denied){ addLog(`${active}: ${attacker.name} は${denied}`); setMessage(denied); return; }
    setActiveState(s=>({...s,battle:s.battle.map(c=>c.uid===attacker.uid?{...c,tapped:true}:c)}));
    addLog(`${active}: ${attacker.name} 攻撃宣言（${ATTACK_INTENT_LABEL[intent.kind]}）`);
    ninjaUsedThisAttackRef.current=false;   // 新しい攻撃なのでニンジャ・ストライクを使い直せる
    // 革命チェンジも「攻撃する時に手札から宣言するプレイ」なので、鬼エンドなどと同じ経路で
    // 一緒に提示する（先に聞いてしまうと、革命チェンジを使った時点で他を宣言できなくなる）
    fireAttackTriggers(attacker,intent);
  };
  // 「攻撃する時」の誘発。革命チェンジで入れ替わった場合は新しいクリーチャーで誘発する。
  // 攻撃先は誘発を積んでから預ける。先に預けるとリゾルバが誘発の前に攻撃を進めてしまう。
  // swapped:true は入れ替え／重ねた後の再発火。
  //  ・攻撃の回数はすでに数えているので数え直さない
  //  ・宣言型プレイは聞き直さない。宣言の窓は攻撃宣言の一度きりで、
  //    革命チェンジも侵略も Jクライムも、そこで宣言したぶんしか使えない
  const fireAttackTriggers=(attacker,intent,{swapped=false}={})=>{
    if(!attacker){ pendingAttackRef.current={intent}; setPendingAttack({intent}); return; }
    // ハイパーモード攻撃時効果：自分の他クリーチャーを1体アンタップ
    const atkHyper=attacker.hyperMode?effectiveCard(attacker).hyperOnAttack:null;
    if(atkHyper?.type==="untapAlly"){
      const allies=stateRef.current[active].battle.filter(c=>c.uid!==attacker.uid);
      if(allies.length>0) setHyperUntapModal({attackerUid:attacker.uid,allies});
    }
    // 攻撃とブロックは「このターンの行動」として合算して数える（回数制限 limitAttackBlock 用）。
    // 「そのターン最初の攻撃か」も同じカウンタから導くので、boolean を別に持つ必要はない
    const firstThisTurn=swapped?false:!(stateRef.current[active].attackBlockThisTurn||0);
    if(!swapped) setActiveState(s=>({ ...s, attackBlockThisTurn: (s.attackBlockThisTurn || 0) + 1 }));
    setTimeout(()=>{
      fireTriggerRef.current("attack",{sourcePid:active,subjectCard:attacker,firstThisTurn,
        attackTarget:intent.kind,noHandPlays:swapped});
      pendingAttackRef.current={intent};
      setPendingAttack({intent});
    },0);
  };
  // 誘発を解決しきってから攻撃先へ進む。解決中に盤面が変わっているので取り直す
  const proceedAttack=(intent)=>{
    const attacker=stateRef.current[active].battle.find(c=>c.uid===attackingUidRef.current);
    if(!attacker){
      addLog("攻撃クリーチャーがバトルゾーンにいないので攻撃は終了");
      setAttackingUid(null);setMessage("");return;
    }
    if(intent.kind==="creature"&&!stateRef.current[otherPid].battle.some(c=>c.uid===intent.targetUid)){
      addLog("攻撃先がバトルゾーンにいないので攻撃は終了");
      setAttackingUid(null);setMessage("");return;
    }
    withBlockStep(attacker.uid,intent,()=>resumeAttack(intent));
  };
  proceedAttackRef.current=proceedAttack;
  const attackerHas=(c,kw)=>
    hasKeyword(c,kw)||computeGrantedKeywords(c,activeState.battle,activeState).includes(kw);
  // マッハファイター（このクリーチャーは、出たターンの間、タップまたはアンタップしている
  // クリーチャーを攻撃できる）。「出たターンの間」だけ有効な、クリーチャー限定の攻撃許可。
  const machFighterActive=card=>!!card?.enteredThisTurn&&attackerHas(card,"machFighter");
  // マッハファイターだけを頼りに攻撃している間は、クリーチャーしか攻撃できない。
  // （スピードアタッカーも持つなら普通に攻撃できるので制限はかからない）
  const machFighterOnly=card=>machFighterActive(card)
    &&!!card?.summonedThisTurn&&!isEvolutionNow(card)&&!attackerHas(card,"speedAttacker");
  // 攻撃先に選べるか。「相手が自分のクリーチャーを選ぶ時、選ばれない」は攻撃先の選択にも効く
  const isUnselectableBy=(card,ownerPid,selectorPid)=>
    selectorPid!==ownerPid && isUnselectableByOpponent(card,stateRef.current[ownerPid]);
  // ブロック・ステップ。攻撃先（クリーチャー／シールド／プレイヤー）を決めた後に必ず通す。
  // 防御側に未タップのブロッカー／ガードマンがいればモーダルを出し、
  // どちらも使わなければ intent をそのまま実行する。
  const defenderHas=(c,kw)=>
    hasKeyword(c,kw)||computeGrantedKeywords(c,otherState.battle,otherState).includes(kw);
  // 「ブロックできない」（denyAttackBlock）で縛られているクリーチャーはブロック候補に出さない
  const readyDefenders=kw=>otherState.battle.filter(c=>!c.tapped&&isCreatureSide(c)&&defenderHas(c,kw)
    &&!(kw==="blocker"&&attackBlockReason(c,otherState,"block")));
  const blockersFor=()=>readyDefenders("blocker");
  // ガードマン: 攻撃先が「自分の他のクリーチャー」の時だけ、攻撃先を自分に変更できる。
  // シールド／プレイヤーへの攻撃や、自分自身が攻撃先の場合は使えない。
  const guardsFor=intent=>intent?.kind!=="creature"?[]
    :readyDefenders("guardman").filter(c=>c.uid!==intent.targetUid);
  const withBlockStep=(attackerUid,intent,proceed)=>{
    const blockers=blockersFor();
    const guards=guardsFor(intent);
    if(blockers.length===0&&guards.length===0){ proceed(); return true; }
    setBlockerModal({attackerUid,blockerUids:blockers.map(b=>b.uid),guardUids:guards.map(g=>g.uid),intent});
    setMessage(`${otherPid.toUpperCase()}: ブロック／ガードマンを選択`);
    return false;
  };
  // ブロックされなかった時に、保留していた攻撃先へ進む
  const resumeAttack=(intent)=>{
    if(!intent) { setMessage("攻撃対象を選択"); return; }
    if(intent.kind==="creature") attackCreatureNow(intent.targetUid);
    else attackPlayerNow();
  };
  // 「相手がこのクリーチャーを選んだ時」の解決後。攻撃で選ばれたなら、そこから攻撃宣言に進む。
  // 効果で選ばれた場合は続きが無い（選んだ効果自体は既に解決済み）。
  const continueAfterHyperTargeted=(m)=>{
    if(m.kind!=="attack") return;
    declareAttackTarget({kind:"creature",targetUid:m.targetUid});
  };
  // 「相手がこのクリーチャーを選んだ時」は攻撃で選ばれた時だけでなく、
  // 相手の効果の対象に選ばれた時にも誘発する（「…開けるか？」等）。
  // 効果の選択が確定した時点で、選ばれた相手クリーチャーを見て誘発させる。
  const fireOnTargetedByEffect=(selectorPid,selectedUids)=>{
    if(!selectedUids||!selectedUids.length) return;
    const oppPid=selectorPid==="p1"?"p2":"p1";
    const opp=stateRef.current[oppPid];
    const hit=(opp?.battle||[]).find(c=>selectedUids.includes(c.uid)&&c.hyperMode
      &&effectiveCard(c).hyperOnTargeted?.type==="breakAttackerShields");
    if(!hit) return;
    setHyperTargetedModal({kind:"effect",targetUid:hit.uid,targetName:hit.name,
      amount:effectiveCard(hit).hyperOnTargeted.amount,breakPid:selectorPid});
  };
  onTargetedRef.current=fireOnTargetedByEffect;
  // ===== 中央破壊パイプライン（スレイヤー/エスケープ置換/離脱トリガーを集約）=====
  const fireLeaveTriggers=(card,ownerPid,viaBattle)=>{
    fireTrigger("leave",{sourcePid:ownerPid,subjectCard:card});
    fireTrigger("destroyed",{sourcePid:ownerPid,subjectCard:card});
    if(viaBattle) fireTrigger("battleDestroy",{sourcePid:ownerPid,subjectCard:card});
  };
  const destroyNow=(card,ownerPid,viaBattle)=>{
    const setSt=ownerPid==="p1"?setP1:setP2;
    setSt(s=>{const {newBattle,extracted}=extractFromBattle(s.battle,card.uid);return {...s,battle:newBattle,grave:[...s.grave,...extracted]};});
    addLog(`[DESTROY] ${card.name} 破壊`);
    setTimeout(()=>fireLeaveTriggers(card,ownerPid,viaBattle),0);
  };
  const hasEscapeNow=(card,ownerPid)=>{
    const st=stateRef.current[ownerPid];
    return card.keywords?.includes("escape")||computeGrantedKeywords(card,st.battle,st).includes("escape");
  };
  // エスケープ: 墓地に置くかわりに、自分のシールドを1つ手札に加える（本体はバトルゾーンに残る）
  const escapeShieldToHand=(card,ownerPid)=>{
    const setSt=ownerPid==="p1"?setP1:setP2;
    setSt(s=>{if(s.shields.length===0)return s;const sh=s.shields[0];return {...s,shields:s.shields.slice(1),hand:[...s.hand,{...sh,tapped:false,faceUp:false}]};});
    addLog(`[ESCAPE] ${card.name} エスケープ：シールド1枚を手札へ（破壊を回避）`);
  };
  // 破壊対象列を順に処理。置換（エスケープ / G-NEO / replaceLeave）はモーダルを挟む
  // （§0: 必ず例外処理で中止できる）。判定は効果による除去と共通の leaveReplacementFor。
  // asked は、中止した置換を同じカードで聞き直さないための控え。
  const processVictims=(victims,idx,onDone,asked=[])=>{
    if(idx>=victims.length){onDone&&onDone();return;}
    const v=victims[idx];
    const stillThere=stateRef.current[v.ownerPid].battle.some(c=>c.uid===v.card.uid);
    if(!stillThere){processVictims(victims,idx+1,onDone,asked);return;}
    // バトルによる破壊なので、置換元の行き先は常に墓地
    const rep=leaveReplacementFor(v.card,v.ownerPid,"grave",asked);
    if(rep){
      setReplacementModal({
        title:rep.title,
        card:v.card,
        message:rep.message,
        applyLabel:rep.applyLabel,
        cancelLabel:rep.cancelLabel,
        onApply:()=>{
          setReplacementModal(null);
          if(rep.kind==="cantLeave")         addLog(`[離れない] ${v.card.name} はバトルゾーンを離れない`);
          else if(rep.kind==="escape")       escapeShieldToHand(v.card,v.ownerPid);
          else if(rep.kind==="gneo")         sacrificeGNeoBases(v.card,v.ownerPid,"grave");
          else if(rep.kind==="replaceLeave"){ if(rep.to==="effect") applyLeaveEffect(v.card,v.ownerPid,rep); else moveLeavingCard(v.card,v.ownerPid,rep.to); }
          processVictims(victims,idx+1,onDone,asked);
        },
        onCancel:()=>{
          // 中止したら、そのカードの次の置換を聞く（無ければ通常どおり破壊される）
          setReplacementModal(null);
          processVictims(victims,idx,onDone,[...asked,`${v.card.uid}#${rep.kind}`]);
        },
      });
      return;
    }
    destroyNow(v.card,v.ownerPid,v.viaBattle);
    processVictims(victims,idx+1,onDone,asked);
  };
  // 置換で、破壊されるかわりに別ゾーンへ送る。破壊ではないので destroyed は誘発せず、
  // leave（バトルゾーンを離れた）だけ誘発する。下に敷かれたカードも一緒に離れる。
  const moveLeavingCard=(card,ownerPid,to)=>{
    const setSt=ownerPid==="p1"?setP1:setP2;
    // 実際に移るのは本体＋下に敷かれたカード全部。シールド化の置換（replaceShieldAdd）は
    // 置かれた枚数ぶん見なければならないので、setSt の前にスタックを読む（sacrificeGNeoBases と同じ）
    const stack=stateRef.current[ownerPid].battle.find(c=>c.uid===card.uid);
    const placed=stack?[stack,...(stack.evolutionBase||[])]:[card];
    setSt(s=>{
      const {newBattle,extracted}=extractFromBattle(s.battle,card.uid);
      if(!extracted.length) return s;
      const moved=extracted.map(c=>({...c,tapped:false,faceUp:false}));
      if(to==="hand")   return {...s,battle:newBattle,hand:[...s.hand,...moved]};
      if(to==="shield") return {...s,battle:newBattle,shields:[...s.shields,...moved],shieldAddedThisTurn:true};
      if(to==="deck")   return {...s,battle:newBattle,deck:[...s.deck,...moved]};
      return {...s,battle:newBattle,mana:[...s.mana,...moved]};
    });
    addLog(`[置換] ${card.name} は破壊されるかわりに${LEAVE_TO_LABELS[to]||"マナゾーン"}へ`);
    setTimeout(()=>fireTrigger("leave",{sourcePid:ownerPid,subjectCard:card}),0);
    if(to==="shield") setTimeout(()=>putShieldsRef.current(ownerPid,placed),0);
  };

  // 「このクリーチャーがバトルする時」。バトルの勝敗を決める**前**に誘発させ、
  // 解決しきってから勝敗を出す（パワーを上げる効果が間に合うように）。
  // バトルは2体の出来事なので、攻撃側・ブロック側の両方で誘発する
  const resolveAttackCreature=(attacker,target)=>{
    setTimeout(()=>{
      fireTriggerRef.current("battle",{sourcePid:active,subjectCard:attacker,opponentCard:target});
      fireTriggerRef.current("battle",{sourcePid:otherPid,subjectCard:target,opponentCard:attacker});
      runWhenResolved(()=>resolveBattleNow(attacker.uid,target.uid));
    },0);
  };
  // バトルの勝敗。「バトルする時」の誘発を解決しきった後に呼ばれるので、
  // パワーはその時点の盤面で数え直す
  const resolveBattleNow=(attackerUid,targetUid)=>{
    const attacker=stateRef.current[active].battle.find(c=>c.uid===attackerUid);
    const target=stateRef.current[otherPid].battle.find(c=>c.uid===targetUid);
    // 誘発の解決中にどちらかが居なくなっていればバトルは起きない
    if(!attacker||!target){ setAttackingUid(null); setTimeout(()=>fireTriggerRef.current("attackEnd",{sourcePid:active,subjectCard:attacker||{}}),0); return; }
    const aEff=getEffectivePower(attacker,activeState,activeState.battle,{attacking:true});
    const dEff=getEffectivePower(target,otherState,otherState.battle);
    addLog(`[VS] ${attacker.name}(${aEff}) vs ${target.name}(${dEff})`);
    const aWin=aEff>=dEff;const dWin=dEff>=aEff;
    const aSlayer=attacker.keywords?.includes("slayer")||computeGrantedKeywords(attacker,activeState.battle,activeState).includes("slayer");
    const dSlayer=target.keywords?.includes("slayer")||computeGrantedKeywords(target,otherState.battle,otherState).includes("slayer");
    const victims=[];
    if(aWin||dSlayer){ addLog(`[WIN] ${target.name} 破壊${!aWin&&dSlayer?"（スレイヤー）":""}`); victims.push({card:target,ownerPid:otherPid,viaBattle:true}); }
    const attackerDies=dWin||aSlayer;
    if(attackerDies){ addLog(`[LOST] ${attacker.name} 破壊${!dWin&&aSlayer?"（スレイヤー）":""}`); victims.push({card:attacker,ownerPid:active,viaBattle:true}); }
    else if(attacker.untapAfterAttack){
      setActiveState(s=>({...s,battle:s.battle.map(c=>c.uid===attacker.uid?{...c,tapped:false,untapAfterAttack:false}:c)}));
      addLog(`${attacker.name}: 攻撃後にアンタップ`);
    }
    setAttackingUid(null);
    // バトルに勝った時（相手を破壊し、自分は生き残った）
    const wonBattle=aWin&&!attackerDies;
    // 攻撃の終わり（攻撃終了ステップ）は破壊の解決が全部終わってから
    setTimeout(()=>processVictims(victims,0,()=>{
      if(wonBattle) fireTrigger("battleWin",{sourcePid:active,subjectCard:attacker});
      fireTrigger("attackEnd",{sourcePid:active,subjectCard:attacker});
    }),0);
  };
  const handleAttackCreature=targetUid=>{
    const attacker=activeState.battle.find(c=>c.uid===attackingUid);
    const target=otherState.battle.find(c=>c.uid===targetUid);
    if(!attacker||!target)return;
    // 攻撃できるのはクリーチャーだけ。タマシードとフィールドは攻撃されない
    if(!isCreatureSide(target)){
      addLog(`${target.name} は ${CARD_TYPE_LABELS[target.type]||"エレメント"} なので攻撃されない`);
      setMessage("クリーチャー以外は攻撃できません");return;
    }
    // 「相手が自分のクリーチャーを選ぶ時、選ばれない」
    if(isUnselectableBy(target,otherPid,active)){
      addLog(`${target.name} は相手に選ばれない`);
      setMessage("このクリーチャーは相手に選ばれません");return;
    }
    // ジャストダイバー等の「攻撃されない」
    if(isUnattackable(target,stateRef.current[otherPid])){
      addLog(`${target.name} は攻撃されない（ジャストダイバー）`);
      setMessage("このクリーチャーは攻撃されません");return;
    }
    // DMの基本ルール: 攻撃できるのは「タップされているクリーチャー」だけ。
    // マッハファイターは出たターンの間、アンタップしているクリーチャーも攻撃できる。
    if(!target.tapped&&!machFighterActive(attacker)){
      addLog(`${target.name} はアンタップしているので攻撃できない`);
      setMessage("アンタップしているクリーチャーは攻撃できません（タップ状態のみ）");return;
    }
    // ハイパーモード：相手に選ばれた時、相手シールドをブレイクしてもよい（ブロックより先）
    const tgtHyper=target.hyperMode?effectiveCard(target).hyperOnTargeted:null;
    if(tgtHyper?.type==="breakAttackerShields"){
      setHyperTargetedModal({kind:"attack",targetUid,targetName:target.name,attackerUid:attacker.uid,
        amount:tgtHyper.amount,breakPid:active});
      return;
    }
    declareAttackTarget({kind:"creature",targetUid});
  };
  const attackCreatureNow=targetUid=>{
    const attacker=activeState.battle.find(c=>c.uid===attackingUid);
    const target=otherState.battle.find(c=>c.uid===targetUid);
    if(!attacker||!target)return;
    resolveAttackCreature(attacker,target);
  };
  // プレイヤーへの攻撃。シールドがあればシールドが代わりに受ける（＝ブレイク）、
  // 無ければ攻撃が通って攻撃側の勝ちになる。宣言の時点では区別しない
  const handleAttackPlayer=()=>{
    const attacker=activeState.battle.find(c=>c.uid===attackingUid);
    if(!attacker)return;
    if(attacker.cantAttackPlayer){addLog(`${attacker.name} はプレイヤーを攻撃できない`);setMessage("このクリーチャーはプレイヤーを攻撃できません（クリーチャーのみ攻撃可）");return;}
    if(machFighterOnly(attacker)){addLog(`${attacker.name} はマッハファイターで攻撃しているのでクリーチャーしか攻撃できない`);setMessage("マッハファイターで攻撃中はクリーチャーのみ攻撃できます");return;}
    declareAttackTarget({kind:"player"});
  };
  const attackPlayerNow=()=>{
    const attacker=activeState.battle.find(c=>c.uid===attackingUid);
    if(!attacker)return;
    // シールドが離れるタイミングで数え直す。「攻撃する時」の誘発でシールドが
    // 増えていれば普通にブレイクし、0枚になっていればそのまま攻撃が通る
    const defShields=stateRef.current[otherPid].shields;
    if(defShields.length===0){ directAttackNow(attacker); return; }
    const attackerPower=getEffectivePower(attacker,activeState,activeState.battle,{attacking:true});
    const breakCount=getBreakCount(attacker,attackerPower,computeGrantedKeywords(attacker,activeState.battle,activeState));
    let shields=[...defShields];const broken=[];
    for(let i=0;i<breakCount;i++){if(shields.length===0)break;broken.push(shields[0]);shields=shields.slice(1);}
    // graveSet: 手札でなく墓地へ送る broken の uid 集合（ボルメテウス置換 / faceUpLeaveTo 置換）
    const finalizeBreak=(graveSet)=>{
      const gset=graveSet||new Set();
      const toGraveCards=broken.filter(c=>gset.has(c.uid));
      const toHandAll=broken.filter(c=>!gset.has(c.uid));
      // ツインパクトは呪文面が「S・トリガー」を持つことがあるので、唱える面を解決してから絞る
      // G・ストライク持ちは S・トリガーの対象から外す（排他）
      const stCards=toHandAll.filter(c=>!hasKeyword(c,"gStrike"));
      const gStrikeCards=toHandAll.filter(c=>hasKeyword(c,"gStrike"));
      const toHand=toHandAll.map(c=>({...c,tapped:false,faceUp:false}));
      // 「このターンに2つ以上自分のシールドがブレイクされていなければ」を書けるよう、
      // ブレイクされた側の枚数を数えておく（ターン終了時に両者リセット）
      setOtherState(s=>({...s,shields,hand:[...s.hand,...toHand],grave:[...s.grave,...toGraveCards],
        shieldsBrokenThisTurn:(s.shieldsBrokenThisTurn||0)+broken.length}));
      if(toGraveCards.length>0) addLog(`[BURN] ${toGraveCards.length}枚を墓地へ（置換効果）`);
      fireShieldTriggers(stCards,otherPid,{delay:800});   // ブレイク演出のあとに解決する
      if(gStrikeCards.length>0){
        gStrikeCards.forEach(c=>addLog(`[GS] G・ストライク「${c.name}」`));
        setGStrikeModal({cards:gStrikeCards,attackerBattle:activeState.battle,attackerPid:active});
      }
      addLog(`[BREAK] ${attacker.name} ${broken.length}枚ブレイク(残${shields.length})`);
      if(shields.length===0)setMessage("シールド全滅！次にプレイヤーを攻撃されると負け");
      if(attacker.untapAfterAttack){
        setActiveState(s=>({...s,battle:s.battle.map(c=>c.uid===attackingUid?{...c,tapped:false,untapAfterAttack:false}:c)}));
        addLog(`${attacker.name}: 攻撃後にアンタップ`);
      }
      setAttackingUid(null);
      setTimeout(()=>fireTrigger("attackEnd",{sourcePid:active,subjectCard:attacker}),0);
    };

    // 「このクリーチャーの各ブレイクの前に」。ブレイクする枚数ぶん誘発させ、
    // 解決しきってから実際にブレイクする。どのシールドが割れるかは既に決まっているので、
    // 1枚ごとに割っては誘発を挟む代わりに、まとめて先に誘発させている
    const breakFlow=()=>{
      const isBolmetheus=attacker.name.includes("ボルメテウス");
      const faceUpToGrave=broken.filter(c=>c.faceUp&&c.faceUpLeaveTo==="grave");
      if(isBolmetheus&&broken.length>0){
        // 置換効果（§0: 必ず例外処理で中止できる）
        setReplacementModal({
          title:"ボルメテウス（置換効果）",
          card:attacker,
          message:`ブレイクしたシールド${broken.length}枚を、手札に加える代わりに墓地に置く（その「S・トリガー」は使えない）。`,
          applyLabel:"墓地に置く（置換）",
          cancelLabel:"例外処理で中止（通常ブレイク）",
          onApply:()=>{setReplacementModal(null);finalizeBreak(new Set(broken.map(c=>c.uid)));},
          onCancel:()=>{setReplacementModal(null);finalizeBreak(null);},
        });
      }else if(faceUpToGrave.length>0){
        // 表向きカードの離脱置換（G城等：表向きで離れる時はかわりに墓地へ）§0で中止可
        setReplacementModal({
          title:"表向きシールドの離脱（置換効果）",
          card:faceUpToGrave[0],
          message:`表向きの「${faceUpToGrave.map(c=>c.name).join("、")}」は、離れる時にかわりに墓地に置く。`,
          applyLabel:"墓地に置く（置換）",
          cancelLabel:"例外処理で中止（通常どおり手札へ）",
          onApply:()=>{setReplacementModal(null);finalizeBreak(new Set(faceUpToGrave.map(c=>c.uid)));},
          onCancel:()=>{setReplacementModal(null);finalizeBreak(null);},
        });
      }else{
        finalizeBreak(null);
      }
    };
    if(broken.length>0){
      setTimeout(()=>{
        for(let i=0;i<broken.length;i++) fireTriggerRef.current("break",{sourcePid:active,subjectCard:attacker});
        runWhenResolved(breakFlow);
      },0);
    }else breakFlow();
  };
  // ハイパー化（コスト支払いによる解放：メインステップ）
  const handleHyperUnlock=uid=>{
    const card=activeState.battle.find(c=>c.uid===uid);
    const unlock=effectiveCard(card)?.hyperUnlock;
    if(!unlock||card.hyperMode) return;
    if(unlock.type==="tapOwnCreature"){
      const allies=activeState.battle.filter(c=>c.uid!==uid&&!c.tapped);
      if(allies.length===0){addLog("ハイパー化の対象（タップできる自分の他のクリーチャー）がいない");setMessage("ハイパー化できません（対象不足）");return;}
      setHyperUnlockModal({sourceUid:uid,allies,desc:"ハイパー化：自分の他のクリーチャーを1体タップする",actionLabel:"ハイパー化"});
    }
  };
  // シールドが1枚も無いところへ攻撃が通った時。ダイレクトアタックは
  // 「プレイヤーへの攻撃」の結果であって、独立した攻撃先ではない
  const directAttackNow=(attacker)=>{
    addLog(`[DIRECT] ${attacker?.name??""} ダイレクトアタック！${active.toUpperCase()} の勝利！`);
    setAttackingUid(null);
    setWinReason("direct");
    setWinner(active.toUpperCase());
  };
  // ターンを終える処理は2つに分かれている。
  //   ① endOfTurnResolution … 「ターンの終わりに」の誘発と、終わりに予約された効果
  //   ② advanceToNextTurn   … アンタップ・フラグのリセット・手番の受け渡し（盤面の帳尻合わせ）
  // 「ターンの残りをとばす」（終末の時計 ザ・クロック）は ① を丸ごと飛ばして ② だけ行う。
  //
  // ① と ② の間には**解決の待ち合わせ**が要る。①の誘発は setTimeout で積まれるので、
  // ここで続けて ② を呼ぶと、相手のターンになってから誘発が解決されてしまう。
  // 攻撃先を預かるのと同じ流儀で、解決しきったのをリゾルバのアイドルで拾って ② へ進む。
  const handleEndTurn=()=>{
    // 解決を待っている間は END TURN がまだ押せるので、二度押しで①を二重に行わないようにする
    if(endingTurnRef.current) return;
    endingTurnRef.current=true;
    endOfTurnResolution();
    // ①の誘発は setTimeout で積まれるので、待ち行列に入れるのもその後ろに並べる。
    // 先に入れてしまうと、まだ誘発が積まれていない一瞬を「解決しきった」と見てしまう
    setTimeout(()=>runWhenResolved(()=>{ endingTurnRef.current=false; advanceToNextTurnRef.current(); }),0);
  };

  const endOfTurnResolution=()=>{
    // 汎用 endOfTurn トリガー（hyperOnly/condition を現状態で同期評価してから発火）
    [{pid:"p1",st:p1},{pid:"p2",st:p2}].forEach(({pid,st})=>{
      const setSelf=pid==="p1"?setP1:setP2;const oPid=pid==="p1"?"p2":"p1";const setOther=pid==="p1"?setP2:setP1;
      [...st.battle,...st.shields.filter(s=>s.faceUp)].forEach(card=>{
        getCardTriggers(card).forEach(tr=>{
          // sourcePid はターンを終えるプレイヤー。target:"self"=自分のターンの終わり /
          // "opponent"=相手のターンの終わり / "both"=各ターンの終わり
          if(!matchTrigger(tr,"endOfTurn",pid,card,{sourcePid:active,activePid:active})) return;
          if(tr.hyperOnly&&!card.hyperMode) return;
          if(tr.condition&&!checkGrantCondition(tr.condition,st,card,stateRef.current[oPid])) return;
          setTimeout(()=>triggerEffect(tr,pid,stateRef.current[pid],setSelf,stateRef.current[oPid],setOther,card.name,{...card}),0);
        });
      });
    });
    // 遅延効果: ニンジャ・ストライクで出したシノビを、このターンの終わりに山札の一番下へ。
    // バトルゾーンに残っているものだけが対象（先に離れていれば何も起きない）
    [{pid:"p1",st:p1,set:setP1},{pid:"p2",st:p2,set:setP2}].forEach(({pid,st,set})=>{
      const due=st.pendingDeckBottom||[];
      if(!due.length) return;
      const back=st.battle.filter(c=>due.includes(c.uid));
      back.forEach(c=>addLog(`[ニンジャ・ストライク] ${pid.toUpperCase()}: ${c.name} を山札の一番下へ`));
      set(s=>{
        const {newBattle,extracted}=due.reduce((acc,uid)=>{
          const r=extractFromBattle(acc.newBattle,uid);
          return {newBattle:r.newBattle,extracted:[...acc.extracted,...r.extracted]};
        },{newBattle:s.battle,extracted:[]});
        return {...s,battle:newBattle,deck:[...s.deck,...extracted.map(c=>({...c,tapped:false,faceUp:false}))],pendingDeckBottom:[]};
      });
    });
    // 遅延効果: pendingRevive（チェスト等）をこのターンの終わりに墓地→BZ
    [{st:p1,set:setP1},{st:p2,set:setP2}].forEach(({st,set})=>{
      if(st.pendingRevive&&st.pendingRevive.length){
        const ids=st.pendingRevive.map(c=>c.uid);
        st.pendingRevive.forEach(c=>addLog(`${c.name} をターン終了時に墓地から出した`));
        set(s=>{const revive=s.grave.filter(c=>ids.includes(c.uid));return {...s,grave:s.grave.filter(c=>!ids.includes(c.uid)),battle:[...s.battle,...revive.map(c=>({...c,tapped:false,enteredThisTurn:true,summonedThisTurn:true}))],pendingRevive:[]};});
      }
    });
    // endOfTurnEffect処理
    [{state:p1,setState:setP1},{state:p2,setState:setP2}].forEach(({state:ps,setState:pss})=>{
      ps.battle.forEach(c=>{
        if(c.endOfTurnEffect?.type==="untapOthers"){
          pss(s=>({...s,battle:s.battle.map(b=>b.uid===c.uid?b:{...b,tapped:false})}));
          addLog(`${c.name}: 自分の他のクリーチャーをアンタップ`);
        }
        if(c.endOfTurnEffect?.type==="destroySelf"){
          pss(s=>{
            const {newBattle,extracted}=extractFromBattle(s.battle,c.uid);
            return extracted.length?{...s,battle:newBattle,grave:[...s.grave,...extracted]}:s;
          });
          addLog(`${c.name}: ターン終了時に破壊`);
        }
      });
    });
  };

  const advanceToNextTurn=()=>{
    // 終了するプレイヤー: このターン限定のフラグのみリセット（タップ状態・cantAttackUntilMyTurnは自分の次のターン開始時まで維持）
    setActiveState(s=>({...s,shieldAddedThisTurn:false,shieldsBrokenThisTurn:0,battle:s.battle.map(c=>({
      ...c,
      cantAttackThisTurn:false,
      untapAfterAttack:false,
      tempBuff:c.tempBuff?.expires==="endOfTurn"?null:c.tempBuff,
    }))}));
    // 相手の常時能力(cantAttackUntilControllerTurn)を考慮し、次に開始するプレイヤーのクリーチャーをアンタップ
    const reactiveCreature=activeState.battle.find(c=>c.reactivePassive?.type==="cantAttackUntilControllerTurn");
    const tappedOtherUids=new Set(otherState.battle.filter(c=>c.tapped).map(c=>c.uid));
    setOtherState(s=>({...s,shieldAddedThisTurn:false,shieldsBrokenThisTurn:0,battle:s.battle.map(c=>({
      ...c,
      // noUntapNextTurn のクリーチャーはこのターン開始時にアンタップしない（フラグはここで解除）
      tapped:c.noUntapNextTurn?true:false,
      noUntapNextTurn:false,
      summonedThisTurn:false,
      enteredThisTurn:false,
      cantAttackThisTurn:false,
      hyperMode:false,
      untapAfterAttack:false,
      tempBuff:c.tempBuff?.expires==="ownTurnStart"?null:c.tempBuff,
      cantAttackUntilMyTurn:!!(reactiveCreature&&tappedOtherUids.has(c.uid)),
    })),mana:s.mana.map(c=>({...c,tapped:false}))}));
    if(reactiveCreature){
      const affected=otherState.battle.filter(c=>tappedOtherUids.has(c.uid));
      if(affected.length>0) addLog(`[反応] ${reactiveCreature.name}: アンタップした${affected.map(c=>c.name).join("、")}は次の自分のターンまで攻撃できない`);
    }
    // 期限付きのプレイヤー制限（呪文を唱えられない／攻撃・ブロックできない／回数制限）の期限切れ。
    // どれも「縛られている側のターンが終わると切れる」ので、restrictions ごと空にする1か所で済む
    if(activeState.restrictions?.length){
      setActiveState(s=>({ ...s, restrictions: [] }));
      addLog(`${active}: 相手の効果による制限が切れた`);
    }
    // 「能力を無視する」も同じ規則で切れる（無視されている側のターンが終わる
    // ＝ 効果を使った側の「次の自分のターンのはじめ」）
    if(activeState.battle.some(c=>c.ignoreAbilities)){
      setActiveState(s=>({...s,battle:s.battle.map(c=>{
        if(!c.ignoreAbilities) return c;
        const m={...c};delete m.ignoreAbilities;return m;
      })}));
      addLog(`${active}: 能力を無視する効果が切れた`);
    }
    setAttackingUid(null);setUsedFinalRevThisTurn(false);setUsedThisTurn(new Set());
    // 行動回数は各ターンで数え直す。相手のターン中もブロックやS・トリガーで増えるので両者ぶん戻す
    //（攻撃／ブロック＝limitAttackBlock、唱えた／出た＝staticDeny の maxPerTurn が読む）
    const clearCounts=s=>(s.attackBlockThisTurn||s.spellsCastThisTurn||s.creaturesPutThisTurn)
      ? { ...s, attackBlockThisTurn:0, spellsCastThisTurn:0, creaturesPutThisTurn:0 } : s;
    setP1(clearCounts);setP2(clearCounts);
    // 「そのターン限り」の召喚許可と使用回数をリセット
    setSummonUsed({});setP1(s=>s.turnSummonFrom?.length?{...s,turnSummonFrom:[]}:s);setP2(s=>s.turnSummonFrom?.length?{...s,turnSummonFrom:[]}:s);
    const next=otherPid;const newTurn=active==="p2"?turn+1:turn;
    addLog(`--- ${next.toUpperCase()} のターン (T${newTurn}) ---`);
    setHandoff({from:active.toUpperCase(),to:next.toUpperCase()});
    setActive(next);setTurn(newTurn);setDrewThisTurn(false);setChargedThisTurn(false);
    // ターンのはじめに（アンタップとフラグのリセットが済んでから発火。sourcePid はターンを始めるプレイヤー）
    // 解決はハンドオフ画面を閉じたあと（resolverBusy に handoff が含まれるため）
    // 「次の自分のターンのはじめに超次元ゾーンから出す」（replaceEnter の release）
    setTimeout(()=>releaseFromHyperRef.current(next),0);
    setTimeout(()=>fireTrigger("startOfTurn",{sourcePid:next}),0);
  };

  // 「ターンの残りをとばす」（終末の時計 ザ・クロック）。
  // この能力を解決した時点で、
  //   ・まだ解決していない効果（待ち行列・解決中のステップ・確認待ちのモーダル）をすべて消す
  //   ・このターンの終わりを含む残りのステップを行わない（endOfTurnResolution を丸ごと飛ばす）
  // そのうえで強制的に次のターンのはじめにする。盤面の帳尻合わせ（アンタップやフラグの
  // リセット）はステップではなくターンの移り変わりそのものなので、advanceToNextTurn は行う。
  const skipRestOfTurn=()=>{
    addLog(`[ターンの残りをとばす] 待機している効果と、このターンの残りをすべて飛ばす`);
    // 解決待ちを全部捨てる
    setPending([]);
    spellAfterCastRef.current=[];setPendingSpellAfterCast([]);
    pendingAttackRef.current=null;setPendingAttack(null);
    // 解決待ちの続き（ターンの終わり・バトル・ブレイク）も捨てる
    // （この後すぐ自分で advanceToNextTurn を呼ぶので、二重に進めない）
    continuationsRef.current=[];setContinuationTick(t=>t+1);endingTurnRef.current=false;
    setActiveSteps(null);setTemplateChoiceModal(null);setTriggerOrderModal(null);
    setReplacementModal(null);setEnterReplaceQueue([]);setShieldAddQueue([]);
    setLeaveReplaceModal(null);setNeoPutModal(null);
    setHandPlayModal(null);setHandPlayPayModal(null);setHandPlayEvoModal(null);
    setActivatedModal(null);setBlockerModal(null);setGStrikeModal(null);
    setFinalRevModal(false);setHyperUntapModal(null);setHyperTargetedModal(null);setHyperUnlockModal(null);
    // 攻撃も中断する（攻撃クリーチャーは既にタップ済みのまま）
    setAttackingUid(null);
    advanceToNextTurn();
  };
  const skipRestOfTurnRef=useRef();
  skipRestOfTurnRef.current=skipRestOfTurn;
  advanceToNextTurnRef.current=advanceToNextTurn;

  return(
    <div className="battle-ui" style={{height:"calc(100vh / var(--ui-scale))",overflow:"hidden",background:"#04040e",fontFamily:"'Noto Sans JP','Segoe UI',sans-serif",color:"#fff",display:"flex",flexDirection:"column"}}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700;900&family=Cinzel:wght@700;900&display=swap');*{box-sizing:border-box;}::-webkit-scrollbar{width:4px;background:#111;}::-webkit-scrollbar-thumb{background:#555;border-radius:4px;}`}</style>
      {cutin&&<CutIn cutin={cutin} onDone={()=>setCutin(null)}/>}
      {hyperModeCutIn&&<HyperModeCutIn creature={hyperModeCutIn} onDismiss={()=>setHyperModeCutIn(null)}/>}
      {winner&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.95)",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",zIndex:700}}>
          {(()=>{
            // EXWIN（ダイレクトアタック以外の特殊勝利）は演出を分ける
            const ex=winReason==="exwin";
            const col=ex?"#c9f":"#ffe066";
            const label=ex?`${winner} EXTRA WIN!`:`${winner} WIN!`;
            const sub=winReason==="deckout"?"山札切れ":winReason==="direct"?"ダイレクトアタック":ex?"特殊勝利":null;
            return(<>
              <div style={{fontFamily:"'Cinzel',serif",fontSize:72,fontWeight:900,color:col,textShadow:`0 0 40px ${col}aa`,lineHeight:1,letterSpacing:4}}>{ex?"✧":"✦"}</div>
              <div style={{fontFamily:"'Cinzel',serif",fontSize:ex?40:48,fontWeight:900,color:col,textShadow:`0 0 30px ${col}`,marginTop:12}}>{label}</div>
              {sub&&<div style={{fontSize:13,color:"#888",marginTop:8,letterSpacing:2}}>{sub}</div>}
            </>);
          })()}
          <div style={{display:"flex",gap:12,marginTop:32}}>
            <button onClick={()=>{setP1(initPlayerState(p1DeckIds,cardDb,p1HyperIds));setP2(initPlayerState(p2DeckIds,cardDb,p2HyperIds));setActive("p1");setDrewThisTurn(true);setChargedThisTurn(false);setAttackingUid(null);setWinner(null);setWinReason(null);setHandoff(null);setTurn(1);setCutin(null);setLogs(["ゲーム開始！"]);setMessage("P1: マナチャージorカードをプレイ");}} style={{padding:"14px 32px",borderRadius:8,background:"linear-gradient(135deg,#ffe066,#ff9900)",border:"none",color:"#000",fontWeight:900,fontSize:16,cursor:"pointer"}}>再戦</button>
            <button onClick={onBackToMenu} style={{padding:"14px 32px",borderRadius:8,background:"#111",border:"1px solid #555",color:"#888",fontWeight:700,fontSize:16,cursor:"pointer"}}>メニューへ</button>
          </div>
        </div>
      )}
      {handoff&&<HandoffScreen from={handoff.from} to={handoff.to} onReady={()=>{setHandoff(null);setMessage(`${active.toUpperCase()}: ドローしてください`);}}/>}
      {activeSteps&&(activeSteps.steps[activeSteps.stepIdx]?.type==="chooseMode"
        ?<TemplateChoiceModal modal={{templates:activeSteps.steps[activeSteps.stepIdx].templates||[],srcCard:activeSteps.srcCard,
             revealed:activeSteps.context?.revealed}}
           onChoose={handleModeChoose} onAbandon={handleModeAbandon}/>
        :<EffectStepModal activeSteps={activeSteps} p1={p1} setP1={setP1} p2={p2} setP2={setP2} addLog={addLog} onAdvance={advanceStep} onException={()=>{addLog("[例外処理] ステップをスキップ");setActiveSteps(null);}}/>)}
      {cipChoiceModal&&<TemplateChoiceModal
        modal={{srcCard:cipChoiceModal.card,
          templates:cipChoiceModal.triggers.map(tr=>({label:triggerLabel(tr)}))}}
        onChoose={i=>{const{run,triggers}=cipChoiceModal;setCipChoiceModal(null);run(triggers[i]);}}
        onAbandon={()=>{addLog("[例外処理] 「出た時」能力を使わない");setCipChoiceModal(null);}}/>}
      {templateChoiceModal&&templateChoiceModal.count>0&&!activeSteps&&<TemplateChoiceModal modal={templateChoiceModal} onChoose={handleTemplateChoose} onAbandon={()=>{addLog("[例外処理] 残りの選択を放棄");setTemplateChoiceModal(null);}}/>}
      {triggerOrderModal&&(()=>{
        // 一覧は開いている間も pendingEffects から作り直す。解決の直後に誘発した能力が
        // 1tick 遅れて積まれても、開いたままの一覧にそのまま並ぶ。
        // ターンプレイヤー → 非ターンプレイヤーの順は、毎回いちばん優先度の高い群だけを出すことで保つ
        const minP=pendingEffects.length?Math.min(...pendingEffects.map(e=>e.priority)):null;
        const entries=minP===null?[]:pendingEffects.filter(e=>e.priority===minP);
        const dropIds=ids=>{
          setPending(p=>p.filter(e=>!ids.includes(e.id)));
          if(entries.every(e=>ids.includes(e.id))) setTriggerOrderModal(null);
        };
        return <TriggerOrderModal entries={entries}
          onChoose={id=>{setTriggerOrderModal(null);const entry=takePending(id);if(entry)resolveEntry(entry);}}
          onDecline={id=>{const entry=entries.find(e=>e.id===id);addLog(`${entry?.sourceName??""}: 能力を発動しなかった`);dropIds([id]);}}
          onDeclineAll={()=>{addLog("任意の誘発能力を発動しなかった");dropIds(entries.filter(e=>e.effect?.optional).map(e=>e.id));}}/>;
      })()}
      {finalRevModal&&<FinalRevolutionModal selfState={activeState} onConfirm={handleFinalRevConfirm} onSkip={()=>{setFinalRevModal(false);setUsedFinalRevThisTurn(true);}}/>}
      {gStrikeModal&&<GStrikeModal cards={gStrikeModal.cards} attackerBattle={gStrikeModal.attackerBattle} onConfirm={uid=>{if(uid){const target=gStrikeModal.attackerPid==="p1"?setP1:setP2;target(s=>({...s,battle:s.battle.map(c=>c.uid===uid?{...c,cantAttackThisTurn:true}:c)}));addLog(`[GS] G・ストライク: ${(gStrikeModal.attackerBattle||[]).find(c=>c.uid===uid)?.name} 今ターン攻撃不可`);}setGStrikeModal(null);}} onSkip={()=>setGStrikeModal(null)}/>}
      {handPlayModal&&<HandPlayModal pid={handPlayModal.pid} plays={handPlayModal.plays} onPlay={handleHandPlay} onSkip={()=>{addLog(`[${handPlayLabel(handPlayModal.plays[0]?.kind)}] ${handPlayModal.pid}: 使わない`);setHandPlayModal(null);}}/>}
      {leaveReplaceModal&&(()=>{const{victim,to,rep,selectedUids,extra}=leaveReplaceModal;
        const next=applied=>{setLeaveReplaceModal(null);
          if(applied){
            if(rep.kind==="cantLeave")        addLog(`[離れない] ${victim.card.name} はバトルゾーンを離れない`);
            else if(rep.kind==="escape")      escapeShieldToHand(victim.card,victim.ownerPid);
            else if(rep.kind==="gneo")        sacrificeGNeoBases(victim.card,victim.ownerPid,to);
            else if(rep.kind==="replaceLeave"){ if(rep.to==="effect") applyLeaveEffect(victim.card,victim.ownerPid,rep); else moveLeavingCard(victim.card,victim.ownerPid,rep.to); }
          }
          // 置換したカードは通常どおりには離れないので、この後の実行から外す。
          // 中止したものは聞き直さないよう leaveAsked に控えて advanceStep をやり直す
          setTimeout(()=>advanceStep(selectedUids,{...extra,
            leaveExempt:[...(extra.leaveExempt||[]),...(applied?[victim.card.uid]:[])],
            leaveAsked:[...(extra.leaveAsked||[]),`${victim.card.uid}#${rep.kind}`]}),0);};
        return <ReplacementModal modal={{title:rep.title,card:victim.card,message:rep.message,
          applyLabel:rep.applyLabel,cancelLabel:rep.cancelLabel}}
          onApply={()=>next(true)} onCancel={()=>next(false)}/>;})()}
      {neoPutModal&&(()=>{const{put,candidates,selectedUids,extra}=neoPutModal;
        const done=baseUids=>{setNeoPutModal(null);
          setTimeout(()=>advanceStep(selectedUids,{...extra,
            neoBases:{...(extra.neoBases||{}),[put.card.uid]:baseUids||[]}}),0);};
        return <EvolutionSelectModal candidates={candidates} card={put.card}
          spec={evolutionSpec(put.card)} ownerState={stateRef.current[put.ownerPid]}
          onConfirm={done} onCancel={()=>done([])}/>;})()}
      {handPlayEvoModal&&(()=>{const{pid,play,spec,candidates,srcEvent}=handPlayEvoModal;
        const done=baseUids=>{setHandPlayEvoModal(null);continueHandPlay(pid,{...play,evolutionBaseUids:baseUids||[]},srcEvent);};
        return <EvolutionSelectModal candidates={candidates} card={play.face||play.card} spec={spec}
          ownerState={stateRef.current[pid]} onConfirm={done} onCancel={()=>done([])}/>;})()}
      {handPlayPayModal&&(()=>{const{pid,payCard,play,srcEvent}=handPlayPayModal;const st=stateRef.current[pid];return(
        <ManaPayModal card={payCard} mana={st.mana} ownerState={st}
          onConfirm={uids=>{setHandPlayPayModal(null);playFromHandDeclared(pid,play,srcEvent,uids);}}
          onCancel={()=>{setHandPlayPayModal(null);addLog(`[${handPlayLabel(play.kind)}] ${pid}: 支払いを取りやめ`);}}/>
      );})()}
      {enterReplaceQueue.length>0&&(()=>{const{ownerPid,card,hit,fire}=enterReplaceQueue[0];
        const zl=ENTER_TO_LABELS[hit.rule.to||"hyper"];
        const done=(apply)=>{setEnterReplaceQueue(q=>q.slice(1));
          if(apply) applyEnterReplacement(ownerPid,card,hit.rule);
          else { addLog(`[置換] 例外処理で中止（「${card.name}」は通常どおり出る）`); setTimeout(fire,0); }};
        return <ReplacementModal modal={{
          title:`${hit.card.name}（置換効果）`, card:hit.card,
          message:`${ownerPid.toUpperCase()} の「${card.name}」がバトルゾーンに出ます。\nかわりにそれを ${ownerPid.toUpperCase()} の${zl}に置きます。`,
          applyLabel:`かわりに${zl}へ置く`, cancelLabel:"例外処理で中止（通常どおり出す）",
        }} onApply={()=>done(true)} onCancel={()=>done(false)}/>;})()}
      {shieldAddQueue.length>0&&(()=>{const{ownerPid,card,hit,batch,fire}=shieldAddQueue[0];
        const zl=SHIELD_ADD_TO_LABELS[hit.rule.to||"grave"];
        const done=(apply)=>{setShieldAddQueue(q=>q.slice(1));
          if(apply){ applyShieldAddReplacement(ownerPid,card,hit.rule); batch.left--; }
          else addLog(`[置換] 例外処理で中止（「${card.name}」は通常どおりシールドゾーンへ）`);
          if(fire) setTimeout(fire,0);};
        return <ReplacementModal modal={{
          title:`${hit.card.name}（置換効果）`, card:hit.card,
          message:`${ownerPid.toUpperCase()} が「${card.name}」をシールドゾーンに置きます。\nかわりにそれを ${ownerPid.toUpperCase()} の${zl}に置きます。`,
          applyLabel:`かわりに${zl}へ置く`, cancelLabel:"例外処理で中止（通常どおり置く）",
        }} onApply={()=>done(true)} onCancel={()=>done(false)}/>;})()}
      {replacementModal&&<ReplacementModal modal={replacementModal} onApply={replacementModal.onApply} onCancel={replacementModal.onCancel}/>}
      {hyperUntapModal&&<HyperUntapModal modal={hyperUntapModal} onSelect={uid=>{setActiveState(s=>({...s,battle:s.battle.map(c=>c.uid===uid?{...c,tapped:false}:c)}));addLog(`ハイパーモード: ${activeState.battle.find(c=>c.uid===uid)?.name} アンタップ`);setHyperUntapModal(null);}} onSkip={()=>setHyperUntapModal(null)}/>}
      {hyperUnlockModal&&<HyperUntapModal modal={hyperUnlockModal} onSelect={uid2=>{
        const srcUid=hyperUnlockModal.sourceUid;
        const srcCard=activeState.battle.find(c=>c.uid===srcUid);
        setActiveState(s=>({...s,battle:s.battle.map(c=>c.uid===uid2?{...c,tapped:true}:c.uid===srcUid?{...c,hyperMode:true}:c)}));
        addLog(`[HYPER化] ${srcCard?.name} ハイパーモード解放！（${activeState.battle.find(c=>c.uid===uid2)?.name} をタップ）`);
        if(srcCard) setHyperModeCutIn(srcCard);
        setHyperUnlockModal(null);
      }} onSkip={()=>setHyperUnlockModal(null)}/>}
      {blockerModal&&<BlockerModal
        blockers={otherState.battle.filter(c=>blockerModal.blockerUids.includes(c.uid)&&!c.tapped)}
        guards={otherState.battle.filter(c=>(blockerModal.guardUids||[]).includes(c.uid)&&!c.tapped)}
        attackerName={activeState.battle.find(c=>c.uid===blockerModal.attackerUid)?.name||""}
        targetName={blockerModal.intent?.kind==="creature"
          ?otherState.battle.find(c=>c.uid===blockerModal.intent.targetUid)?.name
          :otherState.shields.length===0?"プレイヤー（ダイレクトアタック）":"プレイヤー（シールドをブレイク）"}
        onBlock={blockerUid=>{
          const attacker=activeState.battle.find(c=>c.uid===blockerModal.attackerUid);
          const blocker=otherState.battle.find(c=>c.uid===blockerUid);
          setBlockerModal(null);
          if(!attacker||!blocker){setMessage("攻撃対象を選択");return;}
          // ブロックも攻撃と同じ「このターンの行動」として数える（→ fireAttackTriggers と同じカウンタ）
          setOtherState(s=>({ ...s, battle: s.battle.map(c => c.uid === blockerUid ? { ...c, tapped: true } : c),
            attackBlockThisTurn: (s.attackBlockThisTurn || 0) + 1 }));
          addLog(`[BLOCK] ${otherPid.toUpperCase()}: ${blocker.name} でブロック！`);
          // 「相手のクリーチャーが攻撃**または**ブロックした時」（ニンジャ・ストライク）
          setTimeout(()=>fireTrigger("block",{sourcePid:otherPid,subjectCard:blocker}),0);
          resolveAttackCreature(attacker,blocker);
        }}
        onGuard={guardUid=>{
          // ガードマン: 自分をタップして、攻撃先を自分に変更する（ブロックではないのでバトルになる）
          const attacker=activeState.battle.find(c=>c.uid===blockerModal.attackerUid);
          const guard=otherState.battle.find(c=>c.uid===guardUid);
          setBlockerModal(null);
          if(!attacker||!guard){setMessage("攻撃対象を選択");return;}
          setOtherState(s=>({...s,battle:s.battle.map(c=>c.uid===guardUid?{...c,tapped:true}:c)}));
          addLog(`[GUARD] ${otherPid.toUpperCase()}: ${guard.name} のガードマン！攻撃先を変更`);
          resolveAttackCreature(attacker,guard);
        }}
        onDecline={()=>{const intent=blockerModal.intent;setBlockerModal(null);resumeAttack(intent);}}
      />}
      {activatedModal&&<ActivatedAbilityModal entries={activatedModal.entries} onUse={handleUseActivated} onClose={()=>setActivatedModal(null)}/>}
      {hyperTargetedModal&&<HyperTargetedModal modal={hyperTargetedModal} attackerShields={stateRef.current[hyperTargetedModal.breakPid]?.shields.length??0} onUse={()=>{
        const m=hyperTargetedModal;
        const setBreakSt=m.breakPid==="p1"?setP1:setP2;
        const breakSt=stateRef.current[m.breakPid];
        const n=Math.min(m.amount,breakSt.shields.length);
        if(n>0){
          const broken=breakSt.shields.slice(0,n);
          setBreakSt(s=>({...s,shields:s.shields.slice(n),hand:[...s.hand,...broken.map(c=>({...c,tapped:false,faceUp:false}))]}));
          addLog(`${m.targetName} ハイパーモード: ${m.breakPid.toUpperCase()} のシールドを${n}枚ブレイク`);
        }
        setHyperTargetedModal(null);
        continueAfterHyperTargeted(m);
      }} onSkip={()=>{
        const m=hyperTargetedModal;
        setHyperTargetedModal(null);
        continueAfterHyperTargeted(m);
      }}/>}
      <div style={{background:"linear-gradient(90deg,#08001a,#100520,#08001a)",borderBottom:"1px solid #2a1a4a",padding:"7px 14px",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
        <div style={{fontFamily:"'Cinzel',serif",fontSize:15,fontWeight:900,color:"#ffe066",textShadow:"0 0 10px #ffe066",letterSpacing:3}}>DUEL MASTERS</div>
        <div style={{fontSize:11,color:"#999"}}>T{turn} ｜ <span style={{color:active==="p1"?"#4af":"#f84"}}>{active.toUpperCase()} のターン</span>{isFirstTurn&&<span style={{color:"#f84",marginLeft:6,fontSize:10}}>先行</span>}</div>
        <button onClick={onBackToMenu} style={{padding:"3px 10px",borderRadius:4,background:"#111",border:"1px solid #555",color:"#999",cursor:"pointer",fontSize:11}}>← メニュー</button>
      </div>
      <div style={{background:"rgba(20,20,50,0.6)",borderBottom:"1px solid #141428",padding:"5px 14px",fontSize:11,color:"#9ae"}}>{message}</div>
      {isPC?(
        /* ===== PC: 左右分割レイアウト ===== */
        <div style={{flex:1,overflow:"hidden",display:"flex",flexDirection:"row",minHeight:0}}>
          {/* 左：ターンプレイヤー (50%) */}
          <div style={{flex:"0 0 50%",display:"flex",flexDirection:"column",borderRight:"1px solid #2a1a4a",overflow:"hidden"}}>
            <div style={{fontSize:9,color:"#4af",background:"rgba(10,30,80,0.35)",textAlign:"center",padding:"3px",borderBottom:"1px solid #1a1a2a",letterSpacing:2,flexShrink:0}}>◆ ターンプレイヤー</div>
            <div style={{flex:1,overflowY:"auto",padding:"8px 10px"}}>
              {active==="p1"
                ? <PlayerBoard key="p1-active" pid="p1" large state={p1} setState={setP1} otherState={p2} setOtherState={setP2} isActive={true} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p1").length} onOpenActivated={()=>setActivatedModal({pid:"p1",entries:collectActivated("p1")})}/>
                : <PlayerBoard key="p2-active" pid="p2" large state={p2} setState={setP2} otherState={p1} setOtherState={setP1} isActive={true} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p2").length} onOpenActivated={()=>setActivatedModal({pid:"p2",entries:collectActivated("p2")})}/>
              }
            </div>
          </div>
          {/* 右：非ターンプレイヤー (50%) */}
          <div style={{flex:"0 0 50%",display:"flex",flexDirection:"column",overflow:"hidden"}}>
            <div style={{fontSize:9,color:"#f84",background:"rgba(80,15,10,0.25)",textAlign:"center",padding:"3px",borderBottom:"1px solid #1a1a2a",letterSpacing:2,flexShrink:0}}>非ターンプレイヤー</div>
            <div style={{flex:1,overflowY:"auto",padding:"8px 10px"}}>
              {active==="p1"
                ? <PlayerBoard key="p2-inactive" pid="p2" large state={p2} setState={setP2} otherState={p1} setOtherState={setP1} isActive={false} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p2").length} onOpenActivated={()=>setActivatedModal({pid:"p2",entries:collectActivated("p2")})}/>
                : <PlayerBoard key="p1-inactive" pid="p1" large state={p1} setState={setP1} otherState={p2} setOtherState={setP2} isActive={false} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p1").length} onOpenActivated={()=>setActivatedModal({pid:"p1",entries:collectActivated("p1")})}/>
              }
            </div>
          </div>
        </div>
      ):(
        /* ===== モバイル: 上下3分割レイアウト ===== */
        <div style={{flex:1,overflow:"hidden",display:"grid",gridTemplateRows:"1fr 22px 1fr",minHeight:0}}>
          <div style={{overflowY:"auto",padding:"6px 10px",borderBottom:"1px solid #1a1a2a"}}>
            {active==="p1"
              ? <PlayerBoard key="p2" pid="p2" state={p2} setState={setP2} otherState={p1} setOtherState={setP1} isActive={false} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p2").length} onOpenActivated={()=>setActivatedModal({pid:"p2",entries:collectActivated("p2")})}/>
              : <PlayerBoard key="p1" pid="p1" state={p1} setState={setP1} otherState={p2} setOtherState={setP2} isActive={false} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p1").length} onOpenActivated={()=>setActivatedModal({pid:"p1",entries:collectActivated("p1")})}/>
            }
          </div>
          <div style={{overflow:"hidden"}}>
            <StepIndicator drewThisTurn={drewThisTurn} attackingUid={attackingUid}/>
          </div>
          <div style={{overflowY:"auto",padding:"6px 10px",borderTop:"1px solid #1a1a2a"}}>
            {active==="p1"
              ? <PlayerBoard key="p1" pid="p1" state={p1} setState={setP1} otherState={p2} setOtherState={setP2} isActive={true} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p1").length} onOpenActivated={()=>setActivatedModal({pid:"p1",entries:collectActivated("p1")})}/>
              : <PlayerBoard key="p2" pid="p2" state={p2} setState={setP2} otherState={p1} setOtherState={setP1} isActive={true} attackingUid={attackingUid} onDraw={handleDraw} onChargeMana={handleChargeMana} onPlayCard={handlePlayCard} onStartAttack={handleStartAttack} onEndTurn={handleEndTurn} onAttackCreature={handleAttackCreature} onAttackPlayer={handleAttackPlayer} drewThisTurn={drewThisTurn} chargedThisTurn={chargedThisTurn} addLog={addLog} onHyperUnlock={handleHyperUnlock} summonUsed={summonUsed} activatedCount={collectActivated("p2").length} onOpenActivated={()=>setActivatedModal({pid:"p2",entries:collectActivated("p2")})}/>
            }
          </div>
        </div>
      )}
    </div>
  );
}
