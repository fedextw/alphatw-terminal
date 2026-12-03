(function (root) {
  "use strict";
  const listed = [
    ["2330","台積電",/台積電|臺積電|\bTSMC\b|Taiwan Semiconductor Manufacturing/i,"晶圓代工"],
    ["2317","鴻海",/鴻海|\bHon Hai\b|\bFoxconn\b/i,"電子代工"],
    ["2454","聯發科",/聯發科|\bMediaTek\b/i,"IC 設計"],
    ["2308","台達電",/台達電|Delta Electronics/i,"電源與散熱"],
    ["3711","日月光投控",/日月光投控|日月光半導體|ASE Technology/i,"半導體封測"],
    ["2303","聯電",/聯華電子|聯電|\bUMC\b/i,"晶圓代工"],
    ["2337","旺宏",/旺宏|\bMacronix\b/i,"記憶體"],
    ["2408","南亞科",/南亞科技|南亞科|Nanya Technology/i,"記憶體"],
  ];
  const qualifier=/^傳[一-鿿]|傳聞|傳出|消息人士|未證實|尚未|擬議|研議|草案|有意|可能|否認|未(?:拿下|取得|獲得|接獲|獲)|\b(?:rumou?rs?|reportedly|could|might|may |plans? to|testing|proposal|proposed|seeks?|not |denies?|negotiat\w*)\b/i;
  const gain=/(?:取得|獲得|拿下|接獲|贏得)(?:[^，。；]{0,18})訂單|(?:簽署|簽訂)(?:[^，。；]{0,20})(?:供貨|供應|代工)(?:合約|協議)|\b(?:wins?|won|secures?|secured|awarded)\s+(?:(?:an?|the|[\w-]+)\s+){0,5}(?:contracts?|orders?)\b|\bsigned\s+(?:a |an |the )?(?:supply|manufacturing) (?:deal|contract|agreement)/i;
  const drop=/(?:失去|流失)(?:[^，。；]{0,14})訂單|遭(?:終止|撤銷|取消)(?:[^，。；]{0,18})(?:訂單|代工合約|供貨合約)|\b(?:loses?|lost|is stripped of)\s+(?:(?:an?|the|[\w-]+)\s+){0,5}(?:orders?|contracts?)\b/i;
  const tags = [
    ["半導體與 AI",/晶片|半導體|晶圓|先進封裝|輝達|台積電|聯發科|GPU|chip|semiconductor|foundry|NVIDIA|TSMC|AI infrastructure/i],
    ["利率與金融",/通膨|升息|降息|利率|央行|聯準會|FOMC|monetary policy|interest rate|federal funds|inflation|refinancing/i],
    ["能源與運輸",/運價|航運|海運|油價|原油|OPEC|輸油|LNG|crude oil|fuel costs?|shipping|freight/i],
    ["貿易與政策",/關稅|出口管制|禁運|出口限制|tariffs?|export controls?|export restrictions?|export licen[cs]e|entity list/i],
  ];
  const named = (text) => listed.filter(x=>x[2].test(text)).map(([code,name,,sector])=>({code,name,sector}));
  function result(direction,headline,why,check,level) {return {direction,headline,why,check,level};}
  function analyze(title,{kind="manual",issuer=null,context="",policyFinal=false}={}) {
    const a=String(title||"").trim().slice(0,400);
    const whole = [a,String(context||"").slice(0,650)].join("。");
    const topics=tags.filter(x=>x[1].test(whole)).map(x=>x[0]);
    const matched=named(a);
    if (issuer && /^\d{4,6}[A-Z]?$/.test(String(issuer.code))) {
      if (!matched.some(x=>x.code===String(issuer.code))) matched.unshift({code:String(issuer.code),name:String(issuer.name||issuer.code).slice(0,60),sector:"個股公告"});
      if (!topics.length) topics.push("台股重大訊息");
    }
    const stocks=matched.map(x=>({...x,relation:String(x.code)===String(issuer?.code||"")?"公告公司":"原文提及"}));
    const resultOf=(v,impacts=[])=>({...v,topics,stocks,impacts,horizon:"事件公布後數個交易日；看法可能隨新消息改變"});
    if (!a) return resultOf(result("unknown","影響待確認","未取得可分析的標題。","查來源和原始時間。","不足"));
    if (qualifier.test(a)) return resultOf(result("unknown","消息仍待確認","內文提及傳聞、否認、意向、草案或尚未確定。","等正式文件；不要把意向當成簽約。","不足"));
    const contractClauses=a.split(/[。；;！!？?，]/).filter(Boolean);
    const passive=/(?:訂單|代工合約)(?:確定|正式)?由([^，。；]{1,24}?)取得/.exec(a);
    const hasGain=gain.test(a) || Boolean(passive),hasDrop=drop.test(a);
    if ((hasGain || hasDrop) && !qualifier.test(whole)) {
      if (hasGain && hasDrop) return resultOf(result("mixed","訂單訊號有正有負","同一標題同時提及新增與流失訂單，不能只看其中一則。","拆開核對不同公司、金額與生效時間。","不足"));
      const pool = contractClauses.filter(x=>(hasGain?gain:drop).test(x));
      // Only attach directional claims to an actor we can put before the verb.
      const targets=listed.filter(([code,,re])=>(Boolean(passive) && re.test(passive[1])) || pool.some(s=>{
        const m=s.match(re), act=s.match(hasGain?gain:drop);
        if(!m || !act || m.index >= act.index || act.index-(m.index+m[0].length)>30)return false;
        const middle=s.slice(m.index+m[0].length,act.index);
        return !/客戶|供應商|對手|競爭|子公司|供應鏈|的|supplier|customer|rival|competitor|subsidiary|founder|chairman|executive|CEO/i.test(middle);
      })).map(([code,name,,sector])=>({code,name,sector}));
      const anchored = targets.length===1 && stocks.length<=1;
      if (!anchored) return resultOf(result("unknown","有訂單事件，受益方待確認","標題沒辦法單獨確認台股標的是取得訂單者，不能從關鍵字推方向。","核對客戶、承接方及合約文件。","不足"));
      const t=targets[0];
      const official=kind==="official";
      const v=kind==="manual"?"文字情境":official?"公告內容":"媒體標題";
      return resultOf(result(hasGain?"up":"down",`${t.name}｜${hasGain?"取得訂單":"流失訂單"}的影響`, `${v}指向${hasGain?"新增":"減少"}訂單，可能${hasGain?"提高":"降低"}未來營收預期。這不等於股價${hasGain?"上漲":"下跌"}。`, "確認訂單金額、交付期與毛利，並看市場是否早已反映。",official?"公告＋條件推估":"待查證／條件推估"),[{...t,direction:hasGain?"up":"down",relation:"文字指向的直接公司"}]);
    }
    // Monetary policy only when the action is explicit, not a scheduled release title.
    const rates=topics.includes("利率與金融");
    const cut=/(?:聯準會|聯儲|央行|ECB|Fed|Federal Reserve).{0,55}(?:宣布降息|下調.{0,12}利率|降息\d|\b(?:cuts?|lowers?|decreases?)\b.{0,26}(?:rates?|target range))/i.test(a);
    const hike=/(?:聯準會|聯儲|央行|ECB|Fed|Federal Reserve).{0,55}(?:宣布升息|上調.{0,12}利率|升息\d|\b(?:raises?|hikes?|increases?)\b.{0,26}(?:rates?|target range))/i.test(a);
    if (rates && cut!==hike) return resultOf(result(cut?"up":"down",cut?"降息｜融資敏感類股":"升息｜融資敏感類股",
      cut?"融資成本可能下滑，對部分資金需求高的產業偏正面；若降息反映衰退，效果可能反轉。":"融資與折現成本可能上升，對部分資金需求高的產業偏負面；銀行表現不能用同一方向概括。",
      "先檢查與市場預期差多少，再看企業負債和匯率。","產業條件推估"),[{name:"高負債產業／不動產",direction:cut?"up":"down",relation:"間接產業情境"},{name:"金融股",direction:"mixed",relation:"利差與資產品質可能互抵"}]);
    if (topics.includes("貿易與政策") && (policyFinal || /正式(?:公告|生效)|發布最終規則|\bfinal rule\b|\btakes? effect\b/i.test(a))) {
      return resultOf(result("mixed","貿易規則變動｜按產品和地區區分","出口受限和轉單效應可能同時存在；不同產品、客戶和地區的方向不一樣。","對照生效日、限制清單和公司營收曝險。","產業條件推估"),[{name:topics.includes("半導體與 AI")?"半導體供應鏈":"跨境銷售與製造",direction:"mixed",relation:"間接產業情境"}]);
    }
    const cloudAI = /(?:NVIDIA|輝達|AWS|Amazon EC2|Microsoft Azure|Google Cloud)/i.test(a) &&
      /(?:Vera Rubin|Blackwell|GPU|AI (?:compute|computing|accelerators?)|AI 算力)/i.test(a);
    const commerciallyAvailable = /general availability|generally available|(?:現已|正式)(?:商用|上架)|commercially available/i.test(a);
    if (cloudAI && commerciallyAvailable && kind==="official") {
      if (!topics.includes("半導體與 AI")) topics.push("半導體與 AI");
      return resultOf(result("up","AI 算力正式商用｜伺服器供應鏈觀察",
        "正式商用表明算力已向客戶開放，可能有利於 AI 伺服器與相關設備需求；不代表台灣個別廠商已接到單。",
        "核對部署規模、採購公司與供應商名單，再評估台股曝險。","官方商用公告＋間接推估"),
        [{name:"AI 伺服器及設備供應鏈",direction:"up",relation:"間接產業情境"}]);
    }
    const category=topics[0]||"其他新聞";
    return resultOf(result("unknown",`${category}｜方向待確認`,
      stocks.length?"原文有提到公司或公告由該公司發出，但這不等於營收或股價受到正／負面影響。":"目前有主題線索，但證據不足以判斷台股漲跌，也沒有指認個股。",
      "查原文、實際暴露程度、金額或生效時間；產業相關不等於訂單流向。","不足"));
  }
  root.AlphaTWNewsRules={analyze};
  if(typeof module!=="undefined") module.exports=root.AlphaTWNewsRules;
})(typeof window==="undefined"?globalThis:window);
