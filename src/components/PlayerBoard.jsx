import { useState, useEffect } from "react";
import { CIV } from "../constants";
import { getCardCivs, canPayCost, alternateCostAvailable, computeGrantedKeywords, collectSummonPermissions, summonPermissionFor, recycleSpecFor, evolutionSpec, evolutionCandidates, maxEvolutionBases, collectFreeCastPermissions, freeCastPermissionFor, isCreatureSide, cardDisplayName, isUnselectableByOpponent, isUnattackable, spellDenyReason, displayPower } from "../gameLogic";
import { CardFace, CardBack } from "./CardFace";
import { ShieldPile } from "./BoardWidgets";
import { CardEffectText } from "./EffectText";
import { CreatureDetailPanel } from "./CreatureDetailPanel";
import { ExceptionPanel } from "./ExceptionPanel";
import { ManaPayModal } from "./modals/ManaPayModal";
import { TwinPactChoiceModal } from "./modals/TwinPactChoiceModal";
import { AlternateCostModal } from "./modals/AlternateCostModal";
import { EvolutionSelectModal } from "./modals/EvolutionSelectModal";
import { ZoneViewModal } from "./modals/ZoneViewModal";

// ===========================
// PLAYER BOARD
// ===========================
export function PlayerBoard({pid,state,setState,otherState,setOtherState,isActive,attackingUid,onDraw,onChargeMana,onPlayCard,onStartAttack,onEndTurn,onAttackCreature,onAttackPlayer,drewThisTurn,chargedThisTurn,addLog,onHyperUnlock,activatedCount,onOpenActivated,summonUsed,large}){
  const [selHand,setSelHand]=useState(null);
  const [selBattle,setSelBattle]=useState(null);
  const [manaPayModal,setManaPayModal]=useState(null);
  const [twinPactModal,setTwinPactModal]=useState(null);
  const [evolutionSelectModal,setEvolutionSelectModal]=useState(null);
  const [altCostModal,setAltCostModal]=useState(null);
  const [zoneModal,setZoneModal]=useState(null); // null | "grave" | "mana" | "hyper"（超次元ゾーンは閲覧のみ）
  const label=pid==="p1"?"P1":"P2";const color=pid==="p1"?"#4af":"#f84";
  const availMana=state.mana.filter(c=>!c.tapped).length;
  useEffect(()=>{setSelHand(null);setSelBattle(null);setManaPayModal(null);},[isActive]);
  const selectedCard=selHand!==null?state.hand[selHand]:null;
  // 代替コストが使えるか。condition の判定は gameLogic にまとめてある（共通語彙）
  const altCost=selectedCard?alternateCostAvailable(selectedCard,state):null;
  const altCostAvailable=!!altCost;
  // 「進化元1体につきコスト-1」のように、重ねる枚数でコストが変わるカードがある。
  // 進化元を選ぶ前の判定では最大枚数（＝最も軽くなるケース）で見積もり、実際の枚数は支払い画面で確定させる。
  const costOptsFor=(card,bases)=>({ evolutionBaseCount: bases!=null?bases.length:maxEvolutionBases(card,state) });
  // 呪文を唱えられない（ラフルル・ラブ等）。ツインパクトはクリーチャー面が残るので弾かない
  const spellDeny=selectedCard&&selectedCard.type==="spell"
    ?spellDenyReason({...selectedCard,side:"spell"},state,otherState):null;
  const civCheck=selectedCard?(spellDeny?{ok:false,reason:spellDeny}:(()=>{
    const o=costOptsFor(selectedCard);
    return selectedCard.type==="twinpact"
      ?(canPayCost(state.mana,{ ...selectedCard, side: "creature" },state,o).ok
        ||canPayCost(state.mana,{ ...selectedCard, ...selectedCard.spellSide, side: "spell" },state,o).ok
          ?{ok:true}:canPayCost(state.mana,{ ...selectedCard, side: "creature" },state,o))
      :(altCostAvailable&&canPayCost(state.mana,{...selectedCard,cost:selectedCard.alternateCost.cost,civ:selectedCard.alternateCost.civs},state,o).ok)
        ?{ok:true}
        :canPayCost(state.mana,selectedCard,state,o);
  })()):null;
  // G-Zero check
  const gZeroOk=!spellDeny&&selectedCard?.gZero&&state.battle.some(c=>
    (!selectedCard.gZero.nameContains||c.name?.includes(selectedCard.gZero.nameContains))&&
    (!selectedCard.gZero.raceContains||c.race?.includes(selectedCard.gZero.raceContains))
  );
  // コストを支払わずにプレイできるか（アカシック3の「呪文をコストを支払わずに唱えてもよい」等）。
  // ツインパクトは呪文面が対象になることがあるので、両面で判定する。
  // 回数は summonFrom と同じ summonUsed で数える（鍵が #fc / #sf で分かれている）
  const freeCastPerms=collectFreeCastPermissions(state,isActive);
  const freeCastFor=c=>freeCastPermissionFor(c,freeCastPerms,summonUsed||{});
  const twinCreatureFace=c=>({ ...c, side:"creature" });
  const twinSpellFace=c=>({ ...c, ...c.spellSide, uid:c.uid, side:"spell" });
  const freeCastCre=selectedCard&&!spellDeny
    ?freeCastFor(selectedCard.type==="twinpact"?twinCreatureFace(selectedCard):selectedCard):null;
  const freeCastSpl=selectedCard?.type==="twinpact"&&!spellDeny?freeCastFor(twinSpellFace(selectedCard)):null;
  const freeCastPerm=freeCastCre||freeCastSpl;
  // 呪文面だけが許可に合致するツインパクトは、呪文として唱える。
  // 両面とも合致するなら、通常のプレイと同じように面を選ばせる（→ handleFreeCastPlay）
  const freeCastBothSides=!!(freeCastCre&&freeCastSpl);
  const freeCastSide=selectedCard?.type==="twinpact"&&freeCastPerm
    ?(freeCastCre?"creature":"spell"):null;
  const selBattleCard=selBattle?state.battle.find(c=>c.uid===selBattle):null;
  // 墓地・マナからの召喚許可（summonFrom / turnSummonFrom）
  const summonPerms=collectSummonPermissions(state,isActive);
  const canSummonNow=isActive&&drewThisTurn;
  // ゾーンの中身を「召喚できるか」付きで列挙する
  const zoneEntries=zone=>{
    const list=zone==="grave"?state.grave:zone==="hyper"?(state.hyper||[]):state.mana;
    return list.map((card,idx)=>{
      const perm=canSummonNow?summonPermissionFor(card,zone,summonPerms,summonUsed||{}):null;
      // マナから召喚する場合、そのカード自身はコスト支払いに使えない
      const payMana=zone==="mana"?state.mana.filter(c=>c.uid!==card.uid):state.mana;
      // リサイクル: 墓地の呪文を、リサイクル・コストを支払って唱える
      const rec=zone==="grave"&&canSummonNow?recycleSpecFor(card):null;
      const recCard=rec?{...card,cost:rec.cost,civ:rec.civs||card.civ}:null;
      return { card, idx, perm, payable: !!perm&&canPayCost(payMana,card,state,costOptsFor(card)).ok,
        recycle: rec, recycleCard: recCard,
        recyclePayable: !!rec&&canPayCost(payMana,recCard,state).ok };
    });
  };
  const summonableCount=zone=>zoneEntries(zone).filter(e=>e.perm||e.recycle).length;

  // コスト支払いに使えるマナ。マナから召喚したカード自身と、マナ進化の進化元は使えない
  const payableMana=(m)=>{
    const excluded=new Set();
    if(m?.zone==="mana") excluded.add(m.card.uid);
    if(evolutionSpec(m?.card)?.zone==="mana") (m.evolutionBaseUids||[]).forEach(u=>excluded.add(u));
    return excluded.size?state.mana.filter(c=>!excluded.has(c.uid)):state.mana;
  };

  // 進化元の選択を開く（BZ/墓地/マナのどれでも同じ入口）。候補が足りなければ false を返す。
  // NEO は重ねずにも出せるので、候補が0でもモーダルを開く（「重ねずに出す」を押してもらう）
  const openEvolutionSelect=(common)=>{
    const spec=evolutionSpec(common.card);
    const candidates=evolutionCandidates(common.card,state);
    if(candidates.length===0&&!spec?.neo) return false;
    setEvolutionSelectModal({...common,spec,candidates});
    return true;
  };
  // 出す前に進化元を選ぶ必要があるカードか。NEO は type が "creature" のままなので evolution を見る
  const needsEvolutionSelect=card=>card.type==="evo_creature"||!!evolutionSpec(card);

  // G・ゼロ / freeCast の「コストを支払わないプレイ」。マナを1枚もタップせず、paid:false で出す
  // （コスト0のカードを普通にプレイするのは「0を支払った」なので、こちらは通さない）
  const playWithoutPaying=(idx,side=null,baseUids=null,permKey=null)=>onPlayCard(idx, [], side, baseUids, "hand", permKey, false, false);
  const handleHandClick=i=>{if(!isActive)return;setSelBattle(null);setSelHand(selHand===i?null:i);};
  const handleBattleClick=card=>{if(attackingUid&&!isActive){onAttackCreature(card.uid);return;}setSelHand(null);setSelBattle(selBattle===card.uid?null:card.uid);};
  const handleCharge=()=>{if(selHand===null)return;onChargeMana(selHand);setSelHand(null);};
  const handlePlay=()=>{
    if(selHand===null||!civCheck?.ok)return;
    const card=state.hand[selHand];
    if(needsEvolutionSelect(card)){
      if(!openEvolutionSelect({handIdx:selHand,card}))return;
    }else if(card.cost===0&&(!card.spellSide||card.spellSide.cost===0)){const ok=onPlayCard(selHand,[]);if(ok!==false)setSelHand(null);}
    else if(card.type==="twinpact"){setTwinPactModal({handIdx:selHand,card});}
    else if(alternateCostAvailable(card,state)){setAltCostModal({handIdx:selHand,card});}
    else{setManaPayModal({handIdx:selHand,card});}
  };
  const handleManaConfirm=uids=>{
    if(!manaPayModal)return;
    const ok=onPlayCard(manaPayModal.handIdx,uids,manaPayModal.twinpactSide||null,manaPayModal.evolutionBaseUids||null,manaPayModal.zone||"hand",manaPayModal.permKey||null,!!manaPayModal.recycle);
    if(ok!==false)setSelHand(null);
    setManaPayModal(null);
    setZoneModal(null);
  };
  // 墓地・マナからの召喚。手札からのプレイと同じ支払い/進化フローに合流する
  // リサイクルで唱える。支払うのはリサイクル・コストなので、支払いUIには差し替えたカードを渡す
  const handleRecycleFromZone=entry=>{
    setManaPayModal({handIdx:entry.idx,card:entry.recycleCard,zone:"grave",recycle:true});
  };
  const handleSummonFromZone=entry=>{
    const {card,idx,perm}=entry;
    const common={handIdx:idx,card,zone:zoneModal,permKey:perm.key};
    if(needsEvolutionSelect(card)){
      openEvolutionSelect(common);
    }else{
      setManaPayModal(common);
    }
  };
  const handleGZeroPlay=()=>{
    if(!gZeroOk||selHand===null)return;
    const card=state.hand[selHand];
    if(needsEvolutionSelect(card)){
      if(!openEvolutionSelect({handIdx:selHand,card,gZero:true}))return;
    }else{
      const ok=playWithoutPaying(selHand);
      if(ok!==false)setSelHand(null);
    }
  };

  // コストを支払わずにプレイ（マナを1枚もタップしない）
  const handleFreeCastPlay=side=>{
    if(!freeCastPerm||selHand===null)return;
    const card=state.hand[selHand];
    // 両面とも許可に合致するツインパクトは、通常のプレイと同じモーダルで面を選ばせる
    if(freeCastBothSides&&!side){ setTwinPactModal({handIdx:selHand,card,freeCast:true}); return; }
    const useSide=side||freeCastSide;
    if(needsEvolutionSelect(useSide==="spell"?card.spellSide||card:card)){
      if(!openEvolutionSelect({handIdx:selHand,card,freeCast:true,side:useSide,permKey:freeCastPerm.key}))return;
    }else{
      const ok=playWithoutPaying(selHand,useSide,null,freeCastPerm.key);
      if(ok!==false)setSelHand(null);
    }
  };

  // 攻撃宣言はここでは「誰で攻撃するか」を決めるだけ。
  // 革命チェンジ・アタックトリガーは攻撃先を決めた後に BattleScreen 側で処理する。
  const Btn=({children,onClick,col,disabled})=>(<button onClick={onClick} disabled={disabled} style={{padding:"6px 12px",borderRadius:5,border:`1px solid ${col}44`,background:disabled?"#111":`${col}18`,color:disabled?"#aaa":col,cursor:disabled?"not-allowed":"pointer",fontSize:11,fontWeight:700,whiteSpace:"nowrap"}}>{children}</button>);
  return(
    <div style={{display:"flex",flexDirection:"column",overflowY:"auto",minHeight:large?"100%":undefined,background:`rgba(${pid==="p1"?"10,30,80":"80,15,10"},0.1)`,border:`1px solid ${color}22`,borderRadius:12,padding:"10px 12px"}}>
      {selBattleCard&&<CreatureDetailPanel card={selBattleCard} isActive={isActive} drewThisTurn={drewThisTurn} battleZone={state.battle} ownerState={state} onHyperUnlock={onHyperUnlock} onAttack={()=>{onStartAttack(selBattleCard.uid);setSelBattle(null);}} onClose={()=>setSelBattle(null)}/>}
      {manaPayModal&&(
        <ManaPayModal
          card={manaPayModal.card}
          mana={payableMana(manaPayModal)}
          ownerState={state}
          costOpts={costOptsFor(manaPayModal.card,manaPayModal.evolutionBaseUids||[])}
          onConfirm={handleManaConfirm}
          onCancel={()=>setManaPayModal(null)}
        />
      )}
      {twinPactModal&&(
        <TwinPactChoiceModal
          card={twinPactModal.card}
          onSelectCreature={()=>{const{handIdx,card,freeCast}=twinPactModal;setTwinPactModal(null);
            // コストを支払わないプレイは支払いUIを挟まない（面だけ決めてそのまま実行する）
            if(freeCast){handleFreeCastPlay("creature");return;}
            setManaPayModal({handIdx,card:{ ...card, side: "creature" },twinpactSide:"creature"});}}
          onSelectSpell={()=>{const{handIdx,card,freeCast}=twinPactModal;setTwinPactModal(null);
            if(freeCast){handleFreeCastPlay("spell");return;}
            setManaPayModal({handIdx,card:{ ...card, ...card.spellSide, uid: card.uid, grantKeywords: card.grantKeywords, side: "spell" },twinpactSide:"spell"});}}
          onCancel={()=>setTwinPactModal(null)}
        />
      )}
      {altCostModal&&(
        <AlternateCostModal
          card={altCostModal.card}
          onSelectNormal={()=>{const{handIdx,card}=altCostModal;setAltCostModal(null);setManaPayModal({handIdx,card});}}
          onSelectAlternate={()=>{const{handIdx,card}=altCostModal;setAltCostModal(null);setManaPayModal({handIdx,card:{...card,cost:card.alternateCost.cost,civ:card.alternateCost.civs}});}}
          onCancel={()=>setAltCostModal(null)}
        />
      )}
      {evolutionSelectModal&&(
        <EvolutionSelectModal
          candidates={evolutionSelectModal.candidates}
          card={evolutionSelectModal.card}
          spec={evolutionSelectModal.spec}
          ownerState={state}
          onConfirm={baseUids=>{
            const{handIdx,card,gZero,freeCast,side,zone,permKey}=evolutionSelectModal;
            setEvolutionSelectModal(null);
            // G・ゼロ / コストを支払わないプレイはマナを1枚もタップしないので支払いUIを挟まない。
            // permKey は「どの許可を使ったか」。G・ゼロはカード自身の能力なので持たない
            if(gZero||freeCast){
              const ok=playWithoutPaying(handIdx,freeCast?(side||freeCastSide):null,baseUids,freeCast?permKey:null);
              if(ok!==false)setSelHand(null);
            }else{
              setManaPayModal({handIdx,card,evolutionBaseUids:baseUids,zone,permKey});
            }
          }}
          onCancel={()=>setEvolutionSelectModal(null)}
        />
      )}
      {zoneModal&&(
        <ZoneViewModal
          zone={zoneModal}
          entries={zoneEntries(zoneModal)}
          ownerState={state}
          onSummon={handleSummonFromZone}
          onRecycle={handleRecycleFromZone}
          onClose={()=>setZoneModal(null)}
        />
      )}
      {/* Header: PID label + DECK/墓地 boxes + Shield */}
      <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:6,flexWrap:"wrap",flexShrink:0}}>
        <span style={{fontWeight:700,color,fontSize:13}}>
          <span style={{fontFamily:"'Cinzel',serif",fontSize:11,letterSpacing:1,marginRight:4}}>{pid==="p1"?"P1":"P2"}</span>
          {label}{isActive&&<span style={{fontSize:9,color:"#ffe066",marginLeft:6,fontFamily:"'Cinzel',serif",letterSpacing:1}}>◆ ACTIVE</span>}
        </span>
        <div style={{display:"flex",gap:4,marginLeft:"auto",alignItems:"center"}}>
          {/* 超次元ゾーンは公開領域なので、墓地と同じようにいつでも中身を見られる */}
          <div onClick={() => setZoneModal("hyper")} style={{ background: "#04202a", border: "1px solid #66ddff88", borderRadius: 6, padding: "2px 6px", textAlign: "center", minWidth: 36, cursor: "pointer" }}>
            <div style={{ fontSize: 9, color: "#66ddff" }}>超次元</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#9ef", lineHeight: 1.1 }}>{(state.hyper || []).length}</div>
          </div>
          <div style={{background:"#0d1a2e",border:"1px solid #2255aa88",borderRadius:6,padding:"2px 6px",textAlign:"center",minWidth:36}}>
            <div style={{fontSize:9,color:"#5588aa"}}>DECK</div>
            <div style={{fontSize:16,fontWeight:700,color:"#7af",lineHeight:1.1}}>{state.deck.length}</div>
          </div>
          <div onClick={()=>setZoneModal("grave")} style={{background:"#150a2e",border:`1px solid ${summonableCount("grave")>0?"#ffcc66":"#7755aa88"}`,borderRadius:6,padding:"2px 6px",textAlign:"center",minWidth:36,cursor:"pointer"}}>
            <div style={{fontSize:9,color:"#9966bb"}}>墓地{summonableCount("grave")>0&&<span style={{color:"#ffcc66"}}> ▲</span>}</div>
            <div style={{fontSize:16,fontWeight:700,color:"#b8f",lineHeight:1.1}}>{state.grave.length}</div>
          </div>
        </div>
        <div style={{border:"1px solid #3498dbaa",background:"rgba(52,152,219,0.10)",borderRadius:7,padding:"3px 6px"}}>
          <ShieldPile shields={state.shields} canClick={!!(attackingUid&&!isActive)} onBreak={onAttackPlayer}/>
        </div>
      </div>
      {/* BZ with red border */}
      <div style={{flex:1,minHeight:0,display:"flex",flexDirection:"column",border:"1px solid #e74c3caa",background:"rgba(231,76,60,0.12)",borderRadius:7,padding:"5px 7px",marginBottom:6}}>
        <div style={{fontSize:10,fontWeight:400,color:"#f55",marginBottom:4,flexShrink:0}}>バトルゾーン <span style={{color:"#888",fontSize:9}}>(タップで詳細)</span></div>
        <div style={{display:"flex",gap:5,overflowX:"auto",flexWrap:"nowrap",flex:1,alignItems:"center"}}>
          {(()=>{
            const getGranted=c=>computeGrantedKeywords(c,state.battle,state);
            // 攻撃を受ける側では、いま攻撃先に選べないカードを薄く表示する。
            // 攻撃できるのはタップされているクリーチャーだけ（マッハファイターは出たターンの間アンタップでも可）
            const beingAttacked=!!attackingUid&&!isActive;
            const attacker=beingAttacked?otherState.battle.find(c=>c.uid===attackingUid):null;
            const machNow=!!attacker?.enteredThisTurn&&
              (attacker.keywords?.includes("machFighter")||computeGrantedKeywords(attacker,otherState.battle,otherState).includes("machFighter"));
            // 攻撃先に選べないカードは薄く表示する。
            // クリーチャー以外／アンタップ（マッハファイターを除く）に加え、
            // 「相手に選ばれない」「攻撃されない」（ジャストダイバー等）も対象。
            const notTargetable=c=>beingAttacked&&(
              !isCreatureSide(c)||(!c.tapped&&!machNow)
              ||isUnselectableByOpponent(c,state)||isUnattackable(c,state));
            return state.battle.map(c=><CardFace key={c.uid} card={c} inBattle small={!large} selected={selBattle===c.uid||attackingUid===c.uid} dimmed={!!(attackingUid&&attackingUid!==c.uid&&isActive)||notTargetable(c)} onClick={()=>handleBattleClick(c)} grantedKeywords={getGranted(c)}/>);
          })()}
          {state.battle.length===0&&<span style={{color:"#888",fontSize:10,alignSelf:"center"}}>空</span>}
        </div>
      </div>
      {/* Mana + Hand row */}
      <div style={{display:"flex",gap:6,flexShrink:0,height:large?112:96}}>
        <div onClick={()=>setZoneModal("mana")} style={{flex:`0 0 ${large?130:100}px`,cursor:"pointer",border:`1px solid ${summonableCount("mana")>0?"#ffcc66":"#27ae60aa"}`,background:"rgba(39,174,96,0.10)",borderRadius:7,overflow:"hidden",display:"flex",flexDirection:"column"}}>
          <div style={{fontSize:9,fontWeight:400,color:"#4a8",padding:"3px 6px",borderBottom:"1px solid #27ae6033"}}>マナ ({state.mana.length}){summonableCount("mana")>0&&<span style={{color:"#ffcc66"}}> ▲</span>}</div>
          <div style={{flex:1,overflow:"hidden",padding:"2px 4px",display:"flex",flexDirection:"column",gap:1}}>
            {state.mana.slice(0,large?14:10).map((c,i)=>{
              const civs=getCardCivs(c);
              const cv=CIV[civs[0]];
              return <div key={c.uid||i} style={{height:large?16:14,borderRadius:3,background:c.tapped?`${cv?.color}33`:`${cv?.color}88`,border:`1px solid ${cv?.color}55`,fontSize:large?8:7,color:"#fff",padding:"1px 3px",overflow:"hidden",whiteSpace:"nowrap",textOverflow:"ellipsis"}}>{c.tapped?"":"▶"}{c.name}</div>;
            })}
            {state.mana.length>(large?14:10)&&<div style={{fontSize:8,color:"#4a8",textAlign:"center"}}>+{state.mana.length-(large?14:10)}</div>}
          </div>
        </div>
        <div style={{flex:1,overflow:"hidden",display:"flex",flexDirection:"column",border:"1px solid #f1c40faa",background:"rgba(241,196,15,0.10)",borderRadius:7,padding:"5px 7px"}}>
          <div style={{fontSize:10,fontWeight:400,color:"#ca8",marginBottom:4,flexShrink:0}}>手札</div>
          <div style={{display:"flex",gap:5,overflowX:"auto",flexWrap:"nowrap",flex:1,alignItems:"flex-end"}}>
            {state.hand.map((c,i)=>!isActive?<CardBack key={c.uid} tiny onClick={()=>handleHandClick(i)}/>:<CardFace key={c.uid} card={c} small selected={selHand===i} onClick={()=>handleHandClick(i)}/>)}
            {state.hand.length===0&&<span style={{color:"#888",fontSize:10,alignSelf:"center"}}>空</span>}
          </div>
        </div>
      </div>
      {selectedCard&&(
        <div style={{background:"#080818",border:`1px solid ${CIV[getCardCivs(selectedCard)[0]]?.color}55`,borderRadius:8,padding:"8px 12px",marginBottom:8}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
            <div><span style={{fontWeight:700,color:"#fff",fontSize:12}}>{getCardCivs(selectedCard).map(cv=>CIV[cv]?.label).join("")} {cardDisplayName(selectedCard)}</span><span style={{color:"#999",fontSize:10,marginLeft:8}}>コスト:{selectedCard.cost}{selectedCard.type==="creature"&&` / パワー:${displayPower(selectedCard)}`}{selectedCard.race&&` / 種族:${selectedCard.race}`}</span></div>
            <div style={{fontSize:10,color:civCheck?.ok?"#4f8":"#f84",fontWeight:700}}>{civCheck?.ok?`✓ プレイ可 (${availMana}マナ)`:`✗ ${civCheck?.reason}`}</div>
          </div>
          <div style={{fontSize:10,color:"#999",marginTop:4,lineHeight:1.5}}><CardEffectText card={selectedCard}/></div>
        </div>
      )}
      {attackingUid&&!isActive&&(
        <div style={{background:"rgba(255,80,0,0.08)",border:"1px dashed #f8444488",borderRadius:6,padding:"6px 10px",marginBottom:8}}>
          <div style={{fontSize:11,color:"#f84",marginBottom:4,fontFamily:"'Cinzel',serif",letterSpacing:1}}>攻撃対象を選択</div>
          {/* シールドは「プレイヤーへの攻撃を代わりに受ける」ものなので、
              シールドの山を押してもプレイヤーを攻撃するボタンを押しても同じ宣言になる */}
          <div style={{display:"flex", alignItems:"center", gap:8, flexWrap:"wrap"}}>
            <ShieldPile shields={state.shields} canClick onBreak={onAttackPlayer}/>
            <Btn onClick={onAttackPlayer} col="#ff4444">
              {state.shields.length===0?"ダイレクトアタック":"プレイヤーを攻撃"}
            </Btn>
          </div>
        </div>
      )}
      {/* 起動型能力（各ターンに一度〜等）。timing:"any" の能力は相手ターン中でも使えるので isActive とは独立に出す */}
      {activatedCount>0&&onOpenActivated&&(
        <div style={{display:"flex",gap:5,flexWrap:"wrap",marginBottom:8}}>
          <Btn onClick={onOpenActivated} col="#cc99ff">起動能力 ({activatedCount})</Btn>
        </div>
      )}
      {isActive&&(
        <div style={{display:"flex",gap:5,flexWrap:"wrap",marginBottom:8}}>
          {!drewThisTurn&&<Btn onClick={onDraw} col="#44ff88">DRAW</Btn>}
          {drewThisTurn&&!chargedThisTurn&&selHand!==null&&<Btn onClick={handleCharge} col="#8888ff">CHARGE</Btn>}
          {drewThisTurn&&selHand!==null&&<Btn onClick={handlePlay} col="#ff8844" disabled={!civCheck?.ok}>PLAY</Btn>}
          {drewThisTurn&&selHand!==null&&gZeroOk&&<Btn onClick={handleGZeroPlay} col="#ff44ff">G-ZERO</Btn>}
          {drewThisTurn&&selHand!==null&&freeCastPerm&&<Btn onClick={handleFreeCastPlay} col="#66ddff">コスト不要</Btn>}
          {drewThisTurn&&<Btn onClick={onEndTurn} col="#ffaa44">END TURN</Btn>}
        </div>
      )}
      <ExceptionPanel pid={pid} state={state} setState={setState} otherState={otherState} setOtherState={setOtherState} addLog={addLog}/>
    </div>
  );
}
