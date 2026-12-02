import { describe, expect, it } from 'vitest'
import { analyzeContent } from './analyzer'

describe('analyzeContent', () => {
  it('marks coercive fake-police messages as high risk', () => {
    const result = analyzeContent('我是檢察官，你涉及洗錢。偵查不公開，今天內把錢匯到監管帳戶。')
    expect(result.level).toBe('high')
    expect(result.category).toBe('假檢警')
    expect(result.findings.length).toBeGreaterThanOrEqual(3)
  })

  it('keeps ordinary messages low risk', () => {
    const result = analyzeContent('明天下午三點在圖書館見面，記得帶筆記。')
    expect(result.level).toBe('low')
    expect(result.state).toBe('NO_KNOWN_SIGNALS')
    expect(result.score).toBe(0)
  })

  it('flags suspicious URLs', () => {
    const result = analyzeContent('請登入 http://bank-secure-help.top/login')
    expect(result.level).not.toBe('low')
    expect(result.findings.some((finding) => finding.title.includes('HTTPS'))).toBe(true)
  })

  it('treats an official database match as high risk', () => {
    const result = analyzeContent('請到 https://bad.example 登入', {
      status: 'matched',
      searchedDomains: ['bad.example'],
      version: '2026-11-11',
      recordCount: 1,
      matches: [{
        domain: 'bad.example',
        inputDomain: 'bad.example',
        category: '仿冒登入／竊取帳密',
        lastSeen: '20261111',
        sources: [{ id: 1, name: '測試政府資料', datasetUrl: 'https://data.gov.tw/', license: '政府資料開放授權條款', importedRows: 1 }],
      }],
    })
    expect(result.level).toBe('high')
    expect(result.score).toBeGreaterThanOrEqual(85)
    expect(result.summary).toContain('曾出現在官方')
    expect(result.summary).toContain('歷史狀態')
    expect(result.findings[0]?.detail).toContain('不代表目前仍由詐騙者使用')
  })

  it('treats a multi-signal community case match as high risk without a URL', () => {
    const result = analyzeContent('請填寫資料加入另一個社群，沒接電話所以再打電話提醒你完成申請。', undefined, {
      status: 'matched',
      version: '2026-11-11',
      recordCount: 1,
      matches: [{
        id: 'case-1',
        source: '去識別化測試案例',
        observedAt: '2026-11-08',
        category: '社群導流／個資蒐集',
        matchedSignals: [
          { title: '引導加入另一個社群', detail: '導流警訊。' },
          { title: '要求填寫資料', detail: '個資警訊。' },
          { title: '電話追催', detail: '施壓警訊。' },
        ],
      }],
    })
    expect(result.level).toBe('high')
    expect(result.category).toBe('社群導流／個資蒐集')
    expect(result.summary).toContain('社群詐騙案例')
  })

  it('detects an unseen social-engineering combination without database history', () => {
    const result = analyzeContent('活動小編說要留下姓名電話完成登記，再邀請我轉到新的 Telegram 群組，沒回覆還會打電話確認。')
    expect(result.level).toBe('high')
    expect(result.findings.some((finding) => finding.title.includes('個人資料'))).toBe(true)
    expect(result.findings.some((finding) => finding.title.includes('另一個社群'))).toBe(true)
    expect(result.findings.some((finding) => finding.title.includes('多項社交工程'))).toBe(true)
  })

  it('flags form-based personal-data collection even without a URL', () => {
    const result = analyzeContent('請填寫姓名、電話與地址完成活動登記。')
    expect(result.level).toBe('medium')
    expect(result.category).toBe('個資蒐集')
  })

  it('does not show a green result when screenshot OCR confidence is low', () => {
    const result = analyzeContent('晚點再聯絡', undefined, undefined, { source: 'image', ocrConfidence: 42 })
    expect(result.level).toBe('medium')
    expect(result.state).toBe('INSUFFICIENT_EVIDENCE')
    expect(result.findings.some((finding) => finding.title.includes('可信度不足'))).toBe(true)
  })

  it('uses a cautious result for an otherwise unmatched screenshot', () => {
    const result = analyzeContent('明天下午三點見面', undefined, undefined, { source: 'image', ocrConfidence: 91, ocrTextLength: 8 })
    expect(result.level).toBe('medium')
    expect(result.state).toBe('INSUFFICIENT_EVIDENCE')
    expect(result.findings.some((finding) => finding.title.includes('足夠資訊'))).toBe(true)
  })

  it('returns no known signals when OCR is reliable and the visible text is sufficient', () => {
    const text = '媽媽，我晚上六點到家，回去前會先到市場買水果，需要幫妳帶什麼嗎？'
    const result = analyzeContent(text, undefined, undefined, { source: 'image', ocrConfidence: 92, ocrTextLength: text.length })
    expect(result.state).toBe('NO_KNOWN_SIGNALS')
    expect(result.level).toBe('low')
  })

  it('returns insufficient evidence when screenshot OCR fails', () => {
    const result = analyzeContent('', undefined, undefined, {
      source: 'image',
      ocrConfidence: 0,
      ocrFailure: '圖片中沒有辨識到文字',
    })
    expect(result.state).toBe('INSUFFICIENT_EVIDENCE')
    expect(result.score).toBe(0)
    expect(result.summary).toContain('無法充分判斷')
  })

  it('records a partially failed multi-image scan without discarding detected risk', () => {
    const result = analyzeContent('請填寫姓名電話完成登記', undefined, undefined, {
      source: 'image',
      imageCount: 3,
      ocrCompletedCount: 2,
      ocrFailedCount: 1,
      ocrConfidence: 82,
    })
    expect(result.state).toBe('SUSPICIOUS')
    expect(result.findings.some((finding) => finding.title.includes('部分截圖'))).toBe(true)
  })

  it('raises the same Messenger case only when user-provided transaction context adds connected evidence', () => {
    const text = 'Messenger 對話：是的贈送，食安自負。https://kk1.site/HZaNAd 你填寫好，填寫完有個全家訂單號，我拿單號去寄。補充背景：Facebook 上陌生人免費贈送商品，要求離開 Messenger 到外部網站填寫全家寄件訂單與收件資料。'
    const result = analyzeContent(text, {
      status: 'not-matched', matches: [], searchedDomains: ['kk1.site'], version: 'test', recordCount: 0,
    }, undefined, { source: 'image', textSource: 'mixed', ocrConfidence: 71, ocrTextLength: text.length })
    expect(result.state).toBe('HIGH_RISK')
    expect(result.completeness).toBe('medium')
    expect(result.category).toBe('假物流／假買家交易導流')
  })

  it('uses manual text after OCR failure without claiming automatic OCR confidence', () => {
    const result = analyzeContent('請到不明外部網站重新認證並提供驗證碼。', undefined, undefined, {
      source: 'image', textSource: 'user-corrected-ocr', ocrConfidence: 0, ocrCompletedCount: 0,
      ocrFailedCount: 1, ocrTextLength: 22,
    })
    expect(result.state).toBe('SUSPICIOUS')
    expect(result.completeness).toBe('low')
    expect(result.context.ocrConfidence).toBe(0)
  })

  it('uses suspicious state for a weak but known signal', () => {
    const result = analyzeContent('請加 LINE：abc123')
    expect(result.state).toBe('SUSPICIOUS')
    expect(result.level).toBe('medium')
  })

  it('uses a local semantic match when fixed keywords do not match', () => {
    const result = analyzeContent(
      '對方用很繞的方式叫我去別的地方聊，還希望我先交一些聯絡資訊。',
      undefined,
      undefined,
      { source: 'text' },
      {
        status: 'matched',
        model: 'test-model',
        matches: [{ category: '社群導流／個資蒐集', similarity: 0.72, example: '測試案例' }],
      },
    )
    expect(result.level).toBe('medium')
    expect(result.category).toBe('社群導流／個資蒐集')
    expect(result.findings.some((finding) => finding.title.includes('本機語意 AI'))).toBe(true)
  })

  it('normalizes spaced screenshot OCR and flags off-platform marketplace contact', () => {
    const result = analyzeContent('Marketplace 上 架 商 品 有 賣 出 了 嗎 我 家 人 要 買 麻 煩 您 加 下 她 的 LINE : z9617', undefined, undefined, { source: 'image', ocrConfidence: 81, ocrPasses: 2 })
    expect(result.level).toBe('high')
    expect(result.category).toBe('假買家／社群導流')
    expect(result.findings.some((finding) => finding.title.includes('離開原平台'))).toBe(true)
  })

  it('uses an official brand-domain mismatch as high-risk evidence', () => {
    const result = analyzeContent('vip-tcat.whds.shop 宅 急 便 填 寫 收 件 資 料 姓 名 電 話', undefined, undefined, { source: 'image', ocrConfidence: 71, ocrPasses: 2 })
    expect(result.level).toBe('high')
    expect(result.findings.some((finding) => finding.source?.name.includes('黑貓'))).toBe(true)
  })

  it('flags a fake recurring-order notice that diverts to LINE support', () => {
    const result = analyzeContent('訂 單 續 訂 時 間 後 續 將 週 期 性 扣 款 若 您 並 未 設 定 此 筆 交 易 聯 絡 客 服 LINE : am545gce', undefined, undefined, { source: 'image', ocrConfidence: 81, ocrPasses: 2 })
    expect(result.level).toBe('high')
    expect(result.category).toBe('假客服／假訂單')
  })

  it('flags an unnamed high-salary job post that diverts applicants to a private LINE ID', () => {
    const result = analyzeContent(`外商半導體測試設備商的應用工程師 FAE，年薪 150–200 萬，新竹、高雄都有缺。
條件符合的話留言或私訊我聊。
賴👉@aaa886`)
    expect(result.level).toBe('medium')
    expect(result.score).toBeGreaterThanOrEqual(40)
    expect(result.category).toBe('求職招募導流')
    expect(result.findings.some((finding) => finding.title.includes('未具名職缺'))).toBe(true)
  })

  it('does not flag a normal job-page announcement without private contact diversion', () => {
    const result = analyzeContent('本公司公開招募應用工程師，職務內容與投遞方式請查看 https://careers.example.com/jobs/123。')
    expect(result.level).toBe('low')
  })

  it('does not treat ordinary anti-scam education as a scam instruction', () => {
    const result = analyzeContent('165 防詐宣導：切勿匯款、轉帳或提供驗證碼，也不要點擊陌生連結。')
    expect(result.state).toBe('NO_KNOWN_SIGNALS')
    expect(result.score).toBe(0)
  })

  it('still flags scammers who impersonate anti-scam protection to demand action', () => {
    const result = analyzeContent('為了防詐安全驗證，請立即匯款到監管帳戶，並提供驗證碼。')
    expect(result.state).toBe('HIGH_RISK')
    expect(result.findings.some((finding) => finding.title.includes('驗證碼') || finding.title.includes('敏感資料'))).toBe(true)
  })

  it('flags the Messenger gift and unknown logistics-form behavior combination without blacklisting the domain', () => {
    const text = 'Messenger 對話：是的贈送，食安自負。https://kk1.site/HZaNAd 你填寫好，填寫完有個全家訂單號，我拿單號去寄。'
    const result = analyzeContent(text, {
      status: 'not-matched', matches: [], searchedDomains: ['kk1.site'], version: 'test', recordCount: 0,
    })
    expect(result.state).toBe('SUSPICIOUS')
    expect(result.score).toBe(48)
    expect(result.category).toBe('假物流／假買家交易導流')
    expect(result.findings.some((finding) => finding.title.includes('連續交易導流'))).toBe(true)
    expect(result.findings.some((finding) => finding.detail.includes('不代表已確認詐騙'))).toBe(true)
  })

  it('does not flag a normal gift between friends without an external form', () => {
    const result = analyzeContent('這台二手電風扇免費送你，我明天拿到全家門市交給你，食安自負。')
    expect(result.state).toBe('NO_KNOWN_SIGNALS')
  })

  it('does not flag normal FamilyMart instructions on an official domain', () => {
    const result = analyzeContent('全家官方寄件教學：請到 https://www.famiport.com.tw/ 填寫寄件資料並取得訂單號。', {
      status: 'not-matched', matches: [], searchedDomains: ['famiport.com.tw'], version: 'test', recordCount: 0,
    })
    expect(result.state).toBe('NO_KNOWN_SIGNALS')
    expect(result.findings.some((finding) => finding.title.includes('無法確認為全家'))).toBe(false)
  })

  it('flags fake transaction verification that requests financial information', () => {
    const result = analyzeContent('買家說交易受限，請到外部網站重新認證，填寫銀行帳號、密碼與驗證碼才能取消訂單。')
    expect(result.state).toBe('HIGH_RISK')
  })

  it('caps unstable low-confidence OCR at suspicious without independent strong evidence', () => {
    const result = analyzeContent('我是檢察官，今天內請匯款到監管帳戶。', undefined, undefined, {
      source: 'image', textSource: 'automatic-ocr', ocrConfidence: 52, ocrStableCandidateCount: 1, ocrTextLength: 22,
    })
    expect(result.state).toBe('SUSPICIOUS')
    expect(result.completeness).toBe('low')
  })
})

describe('payment pressure in screenshot text', () => {
  const image = { source: 'image', textSource: 'automatic-ocr', ocrConfidence: 89 } as const

  it.each([
    ['由於您昨日在我院手術，造成醫療儀器損壞。醫院再次為您降低賠償金額。請您於明日到窗口繳', '疑似冒充院方索賠'],
    ['在 我 院\n手 術中 , 造成 醫療 儀器 損\n壞 。 醫 院 再 次 為 您 降低 賠償\n侈 舌 。 靖 你 於 明日 到 窗口 紋', '疑似冒充院方索賠'],
    ['麻煩您提交申請，添加專員告知要取消訂單，請專員協助您即可，避免造成不必要的損失與麻煩。', '疑似假金流客服／取消訂單'],
    ['常 扣 款 , 請 透過 此 頁 面 提交 ,.\n\n21:16\n麻煩 您 提交 申請 , 添 加 專員 告知\n要 取消 訂單 , 請 專員 協助 您 即 可 ,\n避免 造成 不 必要 的 損失 與 麻煩 。', '疑似假金流客服／取消訂單'],
  ])('flags the combined clues without requiring a URL: %s', (input, category) => {
    for (const context of [image, { source: 'text' } as const]) {
      const result = analyzeContent(input, undefined, undefined, context)
      expect(result.state).toBe('SUSPICIOUS')
      expect(result.category).toBe(category)
    }
  })

  it.each([
    '門診收費通知：請於明日到窗口繳交掛號費，可在醫院官網查詢收據。',
    '本院醫療設備故障，明日檢查改期，敬請見諒。',
    '我院通報醫療設備損壞，賠償金額由保險公司評估，明日由院方通知。',
    '我院醫療設備損壞，賠償款由院方處理，您不用明日到窗口繳交。',
    '請到原購物平台的訂單頁取消訂單，退款會退回原付款方式。',
    '信用卡持卡人回報盜刷，客服說不用添加專員，請從原購物平台取消訂單。',
    '防詐提醒：不要相信通知你添加專員取消訂單、否則有損失的訊息。',
  ])('does not add a payment pressure warning for normal or defensive text: %s', (input) => {
    const result = analyzeContent(input, undefined, undefined, image)
    expect(result.findings.some((finding) => finding.weight === 38)).toBe(false)
  })
})
