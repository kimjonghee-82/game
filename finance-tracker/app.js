/* ==========================================================================
   가계부 · 배당투자
   모든 데이터는 브라우저 localStorage 에만 저장됩니다 (서버/백엔드 없음).
   0단계: 수동 입력 기반 핵심 기능만 구현. 엑셀 가져오기/주가 자동조회/증권사 연동/
   기기 간 동기화는 다음 단계에서 추가 예정.
   ========================================================================== */

const STORAGE_KEYS = {
  ledgerEntries: 'finance_ledger_entries_v1',
  transactions: 'finance_transactions_v1',
  dividends: 'finance_dividends_v1',
  settings: 'finance_settings_v1',
  recurring: 'finance_recurring_v1',
  currentPrices: 'finance_current_prices_v1',
  fxCache: 'finance_fx_cache_v1',
  cashBalance: 'finance_cash_balance_v1',
};

const EXPENSE_CATEGORIES = ['식비', '교통', '주거/통신', '의료', '교육', '문화/여가', '쇼핑', '경조사/선물', '기타'];
const INCOME_CATEGORIES = ['급여', '부수입', '용돈', '이자/배당', '기타'];

/* ------------------------------- 저장/로드 ------------------------------- */

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    return fallback;
  }
}
function save(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function loadLedger() { return load(STORAGE_KEYS.ledgerEntries, []); }
function saveLedger(v) { save(STORAGE_KEYS.ledgerEntries, v); }
function loadTransactions() { return load(STORAGE_KEYS.transactions, []); }
function saveTransactions(v) { save(STORAGE_KEYS.transactions, v); }
function loadDividends() { return load(STORAGE_KEYS.dividends, []); }
function saveDividends(v) { save(STORAGE_KEYS.dividends, v); }
function loadSettings() { return load(STORAGE_KEYS.settings, { groqApiKey: '', groqVisionModel: '' }); }
function saveSettings(v) { save(STORAGE_KEYS.settings, v); }
/** 매달 반복되는 고정비 템플릿. 실제 가계부 항목(ledger entry)은 이 템플릿을 참고해서
    아직 기록되지 않은 달에는 "예상 지출"로 화면에만 보여지고, 저장소에는 실제로 그 달의
    항목이 추가될 때만 기록됨(ledger entry의 recurringId로 연결). */
function loadRecurring() { return load(STORAGE_KEYS.recurring, []); }
function saveRecurring(v) { save(STORAGE_KEYS.recurring, v); }
/** 보유종목의 현재가는 아직 자동 조회가 없어 수동으로 입력(종목별로 broker|ticker 키로 저장).
    나중에 무료 주가 API를 연동하면 이 값을 자동으로 갱신하도록 바뀔 예정. */
function loadCurrentPrices() { return load(STORAGE_KEYS.currentPrices, {}); }
function saveCurrentPrices(v) { save(STORAGE_KEYS.currentPrices, v); }
function loadFxCache() { return load(STORAGE_KEYS.fxCache, {}); }
function saveFxCache(v) { save(STORAGE_KEYS.fxCache, v); }
/** 계좌에 남아있는 미투자 현금(원화). 전체 계좌 합산 한 값만 간단히 추적함(계좌별 분리는 아직 없음). */
function loadCashBalance() { return load(STORAGE_KEYS.cashBalance, 0); }
function saveCashBalance(v) { save(STORAGE_KEYS.cashBalance, v); }

/** USD 등 외화를 원화로 환산하기 위한 환율 조회(무료, 키 불필요). 같은 날 같은 통화는
    캐시된 값을 그대로 씀(하루에 한 번만 실제로 네트워크 조회). */
async function getRateToKrw(currency) {
  if (currency === 'KRW') return 1;
  const cache = loadFxCache();
  const today = todayStr();
  const cached = cache[currency];
  if (cached && cached.fetchedOn === today) return cached.rate;
  const res = await fetch(`https://open.er-api.com/v6/latest/${currency}`);
  if (!res.ok) throw new Error('환율 API 응답 오류');
  const data = await res.json();
  const rate = data && data.rates && data.rates.KRW;
  if (!rate) throw new Error('환율 정보를 찾을 수 없습니다');
  cache[currency] = { rate, fetchedOn: today };
  saveFxCache(cache);
  return rate;
}

/* -------------------------------- 유틸 -------------------------------- */

function uid() { return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8); }

function toast(msg, ms) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms || 3200);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtAmount(n) {
  if (n === null || n === undefined || isNaN(n)) return '';
  return Number(n).toLocaleString('ko-KR');
}

function dateStrLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayStr() { return dateStrLocal(new Date()); }

/* ------------------------------ 모달 제어 ------------------------------ */

let openModalId = null;
function openModal(id) {
  document.getElementById('modal-backdrop').classList.remove('hidden');
  document.getElementById(id).classList.remove('hidden');
  openModalId = id;
}
function closeModal(id) {
  document.getElementById('modal-backdrop').classList.add('hidden');
  document.getElementById(id).classList.add('hidden');
  if (openModalId === id) openModalId = null;
}
document.getElementById('modal-backdrop').addEventListener('click', () => {
  if (openModalId) closeModal(openModalId);
});

/* -------------------------------- 탭 전환 -------------------------------- */

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
  });
});

/* ============================== 월 단위 이동 ============================== */

let ledgerMonth = todayStr().slice(0, 7); // 'YYYY-MM'

function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${y}년 ${m}월`;
}

document.getElementById('ledger-prev-month').addEventListener('click', () => {
  ledgerMonth = shiftMonth(ledgerMonth, -1);
  renderLedgerTab();
});
document.getElementById('ledger-next-month').addEventListener('click', () => {
  ledgerMonth = shiftMonth(ledgerMonth, 1);
  renderLedgerTab();
});
document.getElementById('ledger-today-btn').addEventListener('click', () => {
  ledgerMonth = todayStr().slice(0, 7);
  renderLedgerTab();
});

/* ============================== 가계부 탭 ============================== */

function fillLedgerCategorySelect(type, selected) {
  const sel = document.getElementById('ledger-category');
  const cats = type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  sel.innerHTML = cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (selected && cats.includes(selected)) sel.value = selected;
}

/** 이 달에 아직 실제로 기록되지 않은 고정비 템플릿을 "예상 지출"로 만들어 반환.
    과거 달은 예상을 보여줘봐야 의미가 없으므로(이미 지난 일이라 실제 기록이 전부임),
    이번 달 이후(이번 달 포함)만 대상으로 함. */
function getProjectedEntriesForMonth(ym, actualMonthEntries) {
  if (ym < todayStr().slice(0, 7)) return [];
  const recurring = loadRecurring().filter(r => r.active);
  const recordedIds = new Set(actualMonthEntries.filter(e => e.recurringId).map(e => e.recurringId));
  return recurring.filter(r => !recordedIds.has(r.id)).map(r => ({
    id: 'projected_' + r.id,
    recurringId: r.id,
    date: ym + '-' + String(r.dayOfMonth).padStart(2, '0'),
    type: 'expense',
    category: r.category,
    amount: r.amount,
    account: r.account,
    memo: r.memo,
    projected: true,
  }));
}

function renderLedgerTab() {
  document.getElementById('ledger-month-label').textContent = formatMonthLabel(ledgerMonth);

  const all = loadLedger();
  const actualMonthEntries = all.filter(e => e.date.startsWith(ledgerMonth));
  const projectedEntries = getProjectedEntriesForMonth(ledgerMonth, actualMonthEntries);
  const monthEntries = [...actualMonthEntries, ...projectedEntries].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));

  const totalIncome = actualMonthEntries.filter(e => e.type === 'income').reduce((s, e) => s + e.amount, 0);
  const totalExpense = actualMonthEntries.filter(e => e.type === 'expense').reduce((s, e) => s + e.amount, 0);
  const totalProjected = projectedEntries.reduce((s, e) => s + e.amount, 0);
  document.getElementById('ledger-total-income').textContent = fmtAmount(totalIncome) + '원';
  document.getElementById('ledger-total-expense').textContent = fmtAmount(totalExpense) + '원';
  document.getElementById('ledger-total-net').textContent = fmtAmount(totalIncome - totalExpense) + '원';
  const projectedEl = document.getElementById('ledger-total-projected');
  if (projectedEl) {
    projectedEl.textContent = totalProjected ? `예상 고정비 ${fmtAmount(totalProjected)}원 더 있음` : '';
    projectedEl.classList.toggle('hidden', !totalProjected);
  }

  // 카테고리별 지출 분포(막대) - 실제 기록된 지출만 집계(예상은 제외)
  const catTotals = {};
  actualMonthEntries.filter(e => e.type === 'expense').forEach(e => {
    catTotals[e.category] = (catTotals[e.category] || 0) + e.amount;
  });
  const maxCat = Math.max(1, ...Object.values(catTotals));
  const sortedCats = Object.entries(catTotals).sort((a, b) => b[1] - a[1]);
  document.getElementById('ledger-category-breakdown').innerHTML = sortedCats.map(([cat, amt]) => `
    <div class="cat-bar-row">
      <div class="cat-bar-label">${escapeHtml(cat)}</div>
      <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${(amt / maxCat * 100).toFixed(0)}%"></div></div>
      <div class="cat-bar-amount">${fmtAmount(amt)}원</div>
    </div>`).join('');

  // 날짜별 그룹 목록
  const groups = {};
  const order = [];
  monthEntries.forEach(e => {
    if (!groups[e.date]) { groups[e.date] = []; order.push(e.date); }
    groups[e.date].push(e);
  });
  const list = document.getElementById('ledger-list');
  list.innerHTML = order.length ? order.map(date => `
    <div class="ledger-date-group">
      <div class="ledger-date-title">${date.slice(5, 7)}/${date.slice(8, 10)}</div>
      ${groups[date].map(e => `
        <div class="ledger-row${e.projected ? ' projected' : ''}" data-id="${e.id}"${e.projected ? ` data-recurring-id="${e.recurringId}"` : ''}>
          <span class="ledger-cat-tag">${e.projected ? '예상' : escapeHtml(e.category)}</span>
          <div class="ledger-main">
            ${e.projected ? `<div class="ledger-account">${escapeHtml(e.category)} · 고정비(예상)</div>` : ''}
            ${e.account ? `<div class="ledger-account">${escapeHtml(e.account)}</div>` : ''}
            ${e.memo ? `<div class="ledger-memo">${escapeHtml(e.memo)}</div>` : ''}
          </div>
          <div class="ledger-amount ${e.type}">${e.type === 'income' ? '+' : '-'}${fmtAmount(e.amount)}원${e.projected ? ' (예상)' : ''}</div>
        </div>`).join('')}
    </div>`).join('') : '<div class="exp-empty">이번 달 등록된 항목이 없어요. 아래 + 버튼으로 추가해보세요.</div>';
}

document.getElementById('ledger-list').addEventListener('click', (e) => {
  const row = e.target.closest('.ledger-row');
  if (!row) return;
  if (row.classList.contains('projected')) {
    openLedgerModalFromRecurring(row.dataset.recurringId);
    return;
  }
  openLedgerModal(row.dataset.id);
});
document.getElementById('btn-add-ledger').addEventListener('click', () => openLedgerModal(null));

let ledgerType = 'expense';
document.getElementById('ledger-type-toggle').addEventListener('click', (e) => {
  const btn = e.target.closest('.type-toggle-btn');
  if (!btn) return;
  ledgerType = btn.dataset.type;
  document.querySelectorAll('#ledger-type-toggle .type-toggle-btn').forEach(b => b.classList.toggle('active', b === btn));
  fillLedgerCategorySelect(ledgerType);
  const recurringCheckbox = document.getElementById('ledger-recurring-checkbox');
  recurringCheckbox.disabled = ledgerType === 'income';
  if (ledgerType === 'income') recurringCheckbox.checked = false;
});

function openLedgerModal(id) {
  const isNew = !id;
  document.getElementById('ledger-modal-title').textContent = isNew ? '항목 추가' : '항목 수정';
  document.getElementById('ledger-id').value = id || '';
  document.getElementById('ledger-recurring-id').value = '';
  document.getElementById('ledger-delete-btn').classList.toggle('hidden', isNew);

  let entry = { date: ledgerMonth + '-' + String(Math.min(new Date().getDate(), 28)).padStart(2, '0'), type: 'expense', category: '', amount: '', account: '', memo: '', recurringId: null };
  if (!isNew) entry = loadLedger().find(x => x.id === id) || entry;
  if (isNew) entry.date = todayStr();

  ledgerType = entry.type;
  document.querySelectorAll('#ledger-type-toggle .type-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.type === ledgerType));
  fillLedgerCategorySelect(ledgerType, entry.category);

  document.getElementById('ledger-date').value = entry.date;
  document.getElementById('ledger-amount').value = entry.amount || '';
  document.getElementById('ledger-account').value = entry.account || '';
  document.getElementById('ledger-memo').value = entry.memo || '';
  document.getElementById('ledger-recurring-id').value = entry.recurringId || '';
  document.getElementById('ledger-recurring-checkbox').checked = !!entry.recurringId;
  document.getElementById('ledger-recurring-checkbox').disabled = ledgerType === 'income';
  openModal('modal-ledger');
}

/** 예상(아직 기록 안 된) 고정비 행을 눌렀을 때: 그 고정비 템플릿 내용을 그대로 채운 "새 항목"
    모달을 열어서, 저장 버튼 한 번으로 바로 이번 달 실제 기록으로 확정할 수 있게 함. */
function openLedgerModalFromRecurring(recurringId) {
  const r = loadRecurring().find(x => x.id === recurringId);
  if (!r) return;
  document.getElementById('ledger-modal-title').textContent = '고정비 확정';
  document.getElementById('ledger-id').value = '';
  document.getElementById('ledger-recurring-id').value = r.id;
  document.getElementById('ledger-delete-btn').classList.add('hidden');

  ledgerType = 'expense';
  document.querySelectorAll('#ledger-type-toggle .type-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.type === 'expense'));
  fillLedgerCategorySelect('expense', r.category);

  document.getElementById('ledger-date').value = ledgerMonth + '-' + String(r.dayOfMonth).padStart(2, '0');
  document.getElementById('ledger-amount').value = r.amount;
  document.getElementById('ledger-account').value = r.account || '';
  document.getElementById('ledger-memo').value = r.memo || '';
  document.getElementById('ledger-recurring-checkbox').checked = true;
  document.getElementById('ledger-recurring-checkbox').disabled = false;
  openModal('modal-ledger');
}

document.getElementById('ledger-cancel-btn').addEventListener('click', () => closeModal('modal-ledger'));

document.getElementById('ledger-save-btn').addEventListener('click', () => {
  const id = document.getElementById('ledger-id').value;
  const date = document.getElementById('ledger-date').value;
  const category = document.getElementById('ledger-category').value;
  const amount = Number(document.getElementById('ledger-amount').value);
  const account = document.getElementById('ledger-account').value.trim();
  const memo = document.getElementById('ledger-memo').value.trim();
  const wantsRecurring = document.getElementById('ledger-recurring-checkbox').checked;
  let recurringId = document.getElementById('ledger-recurring-id').value || null;

  if (!date) { toast('날짜를 입력해주세요'); return; }
  if (!amount) { toast('금액을 입력해주세요'); return; }

  const recurringList = loadRecurring();
  if (wantsRecurring) {
    const dayOfMonth = Number(date.slice(8, 10));
    let tmpl = recurringId ? recurringList.find(r => r.id === recurringId) : null;
    if (!tmpl) {
      tmpl = { id: uid() };
      recurringList.push(tmpl);
      recurringId = tmpl.id;
    }
    Object.assign(tmpl, { category, amount, account, memo, dayOfMonth, active: true });
    saveRecurring(recurringList);
  } else if (recurringId) {
    const tmpl = recurringList.find(r => r.id === recurringId);
    if (tmpl) { tmpl.active = false; saveRecurring(recurringList); }
  }

  const entries = loadLedger();
  let entry = entries.find(x => x.id === id);
  if (!entry) {
    entry = { id: uid(), createdAt: Date.now() };
    entries.push(entry);
  }
  Object.assign(entry, { date, type: ledgerType, category, amount, account, memo, recurringId: wantsRecurring ? recurringId : (entry.recurringId || null) });
  saveLedger(entries);
  closeModal('modal-ledger');
  renderLedgerTab();
  toast('저장했습니다');
});

document.getElementById('ledger-delete-btn').addEventListener('click', () => {
  const id = document.getElementById('ledger-id').value;
  if (!id) return;
  if (!confirm('이 항목을 삭제할까요?')) return;
  saveLedger(loadLedger().filter(x => x.id !== id));
  closeModal('modal-ledger');
  renderLedgerTab();
  toast('삭제했습니다');
});

/* ============================== 거래내역 스크린샷으로 가져오기 ============================== */

function resizeImageToDataUrl(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onload = () => {
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxDim) { height = Math.round(height * maxDim / width); width = maxDim; }
        else if (height > maxDim) { width = Math.round(width * maxDim / height); height = maxDim; }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality || 0.8));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
function estimateBase64Bytes(dataUrl) {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor(base64.length * 3 / 4);
}
/** Groq 비전 API는 이미지 1장당 base64 4MB 제한이 있어서, 그 아래로 여유 있게 맞춤.
    글자가 빽빽한 거래내역 스크린샷은 해상도가 낮으면 숫자를 잘못 읽을 수 있어 1400px로 시작. */
async function resizeImageToDataUrlCapped(file, maxDim, quality, maxBytes = 3.5 * 1024 * 1024) {
  let dim = maxDim;
  let q = quality;
  for (let attempt = 0; attempt < 6; attempt++) {
    const dataUrl = await resizeImageToDataUrl(file, dim, q);
    if (estimateBase64Bytes(dataUrl) <= maxBytes || attempt === 5) return dataUrl;
    q = Math.max(0.4, q - 0.15);
    dim = Math.max(700, Math.round(dim * 0.85));
  }
}

const DEFAULT_GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';

/** qwen3 계열은 사고(thinking) 모드를 지원하는데, 답변에 <think>...</think> 블록이 섞여 나올 수
    있어서 제거하고 나서 JSON을 찾음. reasoning_effort:'none'으로 사고 과정 자체를 끄도록 요청하지만,
    혹시 모델이 그래도 사고 블록을 붙여 보내는 경우에 대비한 안전장치임. */
function extractJsonFromAiText(text) {
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const jsonMatch = withoutThink.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error('AI 응답에서 JSON을 찾을 수 없습니다: ' + text.slice(0, 200));
  }
  try {
    return JSON.parse(jsonMatch[0]);
  } catch (e) {
    throw new Error('AI 응답을 읽을 수 없습니다: ' + jsonMatch[0].slice(0, 200));
  }
}

const SCREENSHOT_ANALYSIS_PROMPT = `당신은 은행/카드 앱에서 캡처한 거래내역 목록 스크린샷을 분석하는 도우미입니다. 사진에 보이는 모든 개별 거래를 빠짐없이 JSON으로 추출하세요.

각 거래는 다음 필드를 가진 객체입니다:
- date: "YYYY-MM-DD" 형식. 연도가 안 보이면 올해(${todayStr().slice(0, 4)})로 추정하세요. "MM.DD" 또는 "MM/DD"만 보이면 올해 연도를 붙이세요.
- description: 가맹점명/적요(화면에 보이는 텍스트 그대로)
- amount: 숫자만(콤마, 원화 기호 제거). 항상 양수.
- type: 돈이 나간 거래(결제, 출금, 이체 보냄)면 "expense", 돈이 들어온 거래(입금, 이체 받음, 환급)면 "income"
- category: 다음 중 가장 적절한 것 하나 고르기: 식비, 교통, 주거/통신, 의료, 교육, 문화/여가, 쇼핑, 경조사/선물, 기타, 급여, 부수입, 용돈, 이자/배당 (expense면 앞쪽 카테고리 중, income이면 뒤쪽 카테고리 중에서 고르세요. 확실하지 않으면 식비 또는 기타)

반드시 아래 형식의 순수 JSON만 응답하세요(설명 텍스트 없이):
{"entries": [{"date":"2026-12-01","description":"스타벅스","amount":4500,"type":"expense","category":"식비"}, ...]}`;

async function analyzeScreenshotsForLedger(files, statusEl) {
  const settings = loadSettings();
  if (!settings.groqApiKey) {
    throw new Error('설정에서 Groq API 키를 먼저 입력해주세요');
  }
  if (statusEl) statusEl.textContent = '이미지 분석 중...';
  const resizedList = [];
  for (const file of files) {
    resizedList.push(await resizeImageToDataUrlCapped(file, 1400, 0.85));
  }
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.groqApiKey },
    body: JSON.stringify({
      model: settings.groqVisionModel || DEFAULT_GROQ_VISION_MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: SCREENSHOT_ANALYSIS_PROMPT },
          ...resizedList.map(url => ({ type: 'image_url', image_url: { url } })),
        ],
      }],
      temperature: 0.1,
      reasoning_effort: 'none',
      max_tokens: 4096,
    }),
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error('AI 분석 요청 실패 (' + res.status + ') ' + errBody.slice(0, 120));
  }
  const data = await res.json();
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw new Error('AI 응답이 비어있습니다');
  const parsed = extractJsonFromAiText(text);
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries.filter(e => e && e.amount && (e.description || e.category));
}

let pendingScreenshotEntries = [];

function renderScreenshotReviewRows() {
  const wrap = document.getElementById('screenshot-review-rows');
  wrap.innerHTML = pendingScreenshotEntries.map((e, i) => `
    <div class="review-row" data-idx="${i}">
      <input type="checkbox" class="review-check" ${e.include ? 'checked' : ''}>
      <div class="review-fields">
        <input type="date" class="review-date" value="${escapeHtml(e.date || todayStr())}">
        <input type="text" class="review-desc" value="${escapeHtml(e.description || '')}" placeholder="내용">
        <input type="number" class="review-amount" value="${e.amount}">
        <select class="review-type">
          <option value="expense"${e.type === 'expense' ? ' selected' : ''}>지출</option>
          <option value="income"${e.type === 'income' ? ' selected' : ''}>수입</option>
        </select>
        <select class="review-category"></select>
      </div>
    </div>`).join('');
  pendingScreenshotEntries.forEach((e, i) => {
    const row = wrap.children[i];
    const catSel = row.querySelector('.review-category');
    const cats = e.type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    catSel.innerHTML = cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if (cats.includes(e.category)) catSel.value = e.category;
  });
}

document.getElementById('screenshot-review-rows').addEventListener('change', (e) => {
  const row = e.target.closest('.review-row');
  if (!row) return;
  const idx = Number(row.dataset.idx);
  const entry = pendingScreenshotEntries[idx];
  if (e.target.classList.contains('review-check')) entry.include = e.target.checked;
  else if (e.target.classList.contains('review-date')) entry.date = e.target.value;
  else if (e.target.classList.contains('review-desc')) entry.description = e.target.value;
  else if (e.target.classList.contains('review-amount')) entry.amount = Number(e.target.value);
  else if (e.target.classList.contains('review-type')) { entry.type = e.target.value; renderScreenshotReviewRows(); }
  else if (e.target.classList.contains('review-category')) entry.category = e.target.value;
});

document.getElementById('btn-import-screenshot').addEventListener('click', () => {
  document.getElementById('screenshot-photo-input').click();
});

document.getElementById('screenshot-photo-input').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (!files.length) return;
  const statusEl = document.getElementById('screenshot-review-status');
  statusEl.textContent = '';
  try {
    toast('스크린샷 분석 중...', 10000);
    const entries = await analyzeScreenshotsForLedger(files, statusEl);
    if (!entries.length) { toast('인식된 거래가 없어요. 다른 스크린샷으로 시도해주세요', 4000); return; }
    pendingScreenshotEntries = entries.map(x => ({ ...x, include: true }));
    renderScreenshotReviewRows();
    document.getElementById('screenshot-account').value = '';
    openModal('modal-screenshot-review');
    toast(`${entries.length}건 인식했어요. 확인 후 추가해주세요`, 3000);
  } catch (err) {
    toast('⚠️ ' + err.message, 6000);
  }
});

document.getElementById('screenshot-cancel-btn').addEventListener('click', () => closeModal('modal-screenshot-review'));

document.getElementById('screenshot-confirm-btn').addEventListener('click', () => {
  const account = document.getElementById('screenshot-account').value.trim();
  const toAdd = pendingScreenshotEntries.filter(e => e.include && e.amount);
  if (!toAdd.length) { toast('추가할 항목을 선택해주세요'); return; }
  const entries = loadLedger();
  toAdd.forEach(e => {
    entries.push({
      id: uid(), createdAt: Date.now(),
      date: e.date, type: e.type === 'income' ? 'income' : 'expense',
      category: e.category || '기타', amount: e.amount, account, memo: e.description || '',
    });
  });
  saveLedger(entries);
  closeModal('modal-screenshot-review');
  renderLedgerTab();
  toast(`${toAdd.length}건을 가계부에 추가했습니다`);
});

/* ============================== 배당투자 탭 ============================== */

let divGroup = 'holdings'; // 'holdings' | 'dividends'

function renderDivGroupTabs() {
  document.getElementById('div-group-tabs').innerHTML = `
    <button type="button" class="div-group-btn${divGroup === 'holdings' ? ' active' : ''}" data-group="holdings">종목</button>
    <button type="button" class="div-group-btn${divGroup === 'dividends' ? ' active' : ''}" data-group="dividends">배당</button>`;
}
document.getElementById('div-group-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.div-group-btn');
  if (!btn || btn.dataset.group === divGroup) return;
  divGroup = btn.dataset.group;
  renderDividendTab();
});

/** 종목코드(ticker)가 비어있을 수 있어서(스크린샷에 코드가 안 보이는 경우가 많음) ticker만으로
    키를 만들면 서로 다른 종목이 같은 빈 문자열 키로 뭉쳐버림. ticker가 있으면 그걸 쓰고,
    없으면 종목명으로 대신함. */
function holdingKey(broker, accountType, ticker, name) {
  return broker + '|' + (accountType || '일반') + '|' + (ticker || name || '');
}

/** 매수/매도 거래내역으로부터 종목별 보유수량·평균단가(이동평균법)를 계산 */
/** 같은 종목이라도 계좌 종류(일반/연금저축/ISA/IRP 등)가 다르면 별도 보유로 취급함
    (실제로도 계좌 간에는 매매 단가가 섞이지 않고, 세금 처리도 계좌별로 다름). */
function computeHoldings(transactions) {
  const byKey = {};
  const sorted = [...transactions].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  sorted.forEach(tx => {
    const accountType = tx.accountType || '일반';
    const key = holdingKey(tx.broker, accountType, tx.ticker, tx.name);
    if (!byKey[key]) byKey[key] = { key, broker: tx.broker, accountType, ticker: tx.ticker, name: tx.name, currency: tx.currency, quantity: 0, totalCost: 0 };
    const h = byKey[key];
    h.name = tx.name || h.name;
    h.currency = tx.currency || h.currency;
    if (tx.type === 'buy') {
      h.totalCost += tx.quantity * tx.price;
      h.quantity += tx.quantity;
    } else {
      // 매도분은 그 시점까지의 평균단가로 원가에서 차감(이동평균법)
      const avgPrice = h.quantity > 0 ? h.totalCost / h.quantity : 0;
      h.totalCost -= avgPrice * tx.quantity;
      h.quantity -= tx.quantity;
    }
  });
  return Object.values(byKey)
    .filter(h => h.quantity > 0.0000001)
    .map(h => ({ ...h, avgPrice: h.totalCost / h.quantity }));
}

const HOLDING_ICON_COLORS = ['#0e9f6e', '#2563eb', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#be185d'];
function colorForHoldingKey(key) {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return HOLDING_ICON_COLORS[Math.abs(hash) % HOLDING_ICON_COLORS.length];
}

const PORTFOLIO_GROUP_COLORS = ['#0e9f6e', '#2563eb', '#d97706', '#7c3aed', '#0891b2', '#be185d'];

async function renderHoldingsView() {
  const holdings = computeHoldings(loadTransactions());
  const prices = loadCurrentPrices();
  const enriched = holdings.map(h => {
    const priceInfo = prices[h.key];
    const currentPrice = priceInfo ? priceInfo.price : null;
    const hasPrice = currentPrice !== null;
    const marketValue = hasPrice ? currentPrice * h.quantity : h.totalCost; // 현재가 없으면 매입원가로 대체(총액·비중 계산용)
    const pl = hasPrice ? marketValue - h.totalCost : null;
    const plPct = (pl !== null && h.totalCost) ? (pl / h.totalCost * 100) : null;
    return { ...h, currentPrice, hasPrice, marketValue, pl, plPct };
  });

  const list = document.getElementById('holdings-list');
  const cashBalance = loadCashBalance();
  if (!enriched.length && !cashBalance) {
    document.getElementById('holdings-summary').innerHTML = '';
    list.innerHTML = '<div class="exp-empty">보유 종목이 없어요. 아래 + 버튼으로 매수를 추가해보세요.</div>';
    return;
  }

  // 국내주식(KRW)은 계좌 종류별로, 해외주식(USD)은 하나로 묶어서 "총 평가액 구성"을 계산.
  // 통화가 섞여 있으면 원화로 환산해야 하나의 총액으로 합칠 수 있음.
  const usdHoldings = enriched.filter(h => h.currency === 'USD');
  let usdToKrw = 1;
  if (usdHoldings.length) {
    try { usdToKrw = await getRateToKrw('USD'); } catch (e) { console.warn('환율 조회 실패', e); }
  }

  const groups = [];
  [...new Set(enriched.filter(h => h.currency === 'KRW').map(h => h.accountType))].forEach(at => {
    const items = enriched.filter(h => h.currency === 'KRW' && h.accountType === at);
    groups.push({ label: `국내주식 · ${at}`, items, value: items.reduce((s, h) => s + h.marketValue, 0), cost: items.reduce((s, h) => s + h.totalCost, 0) });
  });
  if (usdHoldings.length) {
    groups.push({
      label: '해외주식',
      items: usdHoldings,
      value: usdHoldings.reduce((s, h) => s + h.marketValue, 0) * usdToKrw,
      cost: usdHoldings.reduce((s, h) => s + h.totalCost, 0) * usdToKrw,
    });
  }
  if (cashBalance) groups.push({ label: '예수금', items: [], value: cashBalance, cost: cashBalance, cash: true });
  groups.forEach((g, i) => { g.color = PORTFOLIO_GROUP_COLORS[i % PORTFOLIO_GROUP_COLORS.length]; });

  const grandValue = groups.reduce((s, g) => s + g.value, 0);
  const grandCost = groups.reduce((s, g) => s + g.cost, 0);
  const grandPl = grandValue - grandCost;
  const grandPlPct = grandCost ? (grandPl / grandCost * 100) : 0;
  const anyPriced = enriched.some(h => h.hasPrice);

  document.getElementById('holdings-summary').innerHTML = `
    <div class="portfolio-summary">
      <div class="portfolio-total-label">총 평가액</div>
      <div class="portfolio-total-value">${fmtAmount(Math.round(grandValue))}원</div>
      ${anyPriced ? `<div class="portfolio-total-pl ${grandPl >= 0 ? 'pl-positive' : 'pl-negative'}">${grandPl >= 0 ? '+' : ''}${fmtAmount(Math.round(grandPl))}원 (${grandPlPct >= 0 ? '+' : ''}${grandPlPct.toFixed(2)}%)</div>` : ''}
      <div class="portfolio-bar">
        ${groups.map(g => `<div class="portfolio-bar-seg" style="width:${grandValue ? (g.value / grandValue * 100).toFixed(2) : 0}%;background:${g.color}"></div>`).join('')}
      </div>
      <div class="portfolio-breakdown">
        ${groups.map(g => {
          const gPl = g.value - g.cost;
          const gPlPct = g.cost ? (gPl / g.cost * 100) : 0;
          const groupPriced = g.items.some(h => h.hasPrice);
          const pct = grandValue ? (g.value / grandValue * 100).toFixed(0) : 0;
          return `
          <div class="portfolio-breakdown-row${g.cash ? ' clickable' : ''}"${g.cash ? ' id="cash-balance-row"' : ''}>
            <span class="portfolio-dot" style="background:${g.color}"></span>
            <div class="portfolio-breakdown-label">${escapeHtml(g.label)}<span class="portfolio-breakdown-pct">${pct}%</span></div>
            <div class="portfolio-breakdown-figures">
              <div class="portfolio-breakdown-value">${fmtAmount(Math.round(g.value))}원</div>
              ${groupPriced ? `<div class="portfolio-breakdown-pl ${gPl >= 0 ? 'pl-positive' : 'pl-negative'}">${gPl >= 0 ? '+' : ''}${fmtAmount(Math.round(gPl))}원 (${gPlPct >= 0 ? '+' : ''}${gPlPct.toFixed(2)}%)</div>` : ''}
            </div>
          </div>`;
        }).join('')}
        ${!cashBalance ? `<div class="portfolio-breakdown-row clickable" id="cash-balance-row">
          <span class="portfolio-dot" style="background:#ccc"></span>
          <div class="portfolio-breakdown-label">예수금 입력</div>
        </div>` : ''}
      </div>
    </div>
    <div class="holdings-section-title">내 주식</div>`;

  list.innerHTML = enriched.length ? enriched.map(h => {
    const label = (h.name || h.ticker || '?').trim();
    const initial = label.slice(0, 1);
    const currencySuffix = h.currency === 'USD' ? '$' : '원';
    const isExpanded = expandedHoldingKey === h.key;
    const rowHtml = `
    <div class="holding-row${isExpanded ? ' expanded' : ''}" data-key="${escapeHtml(h.key)}">
      <div class="holding-icon" style="background:${colorForHoldingKey(h.key)}">${escapeHtml(initial)}</div>
      <div class="holding-info">
        <div class="holding-name">${escapeHtml(label)}</div>
        <div class="holding-qty">${escapeHtml(h.broker)} · ${escapeHtml(h.accountType)} · ${fmtAmount(h.quantity)}주 · 평균 ${fmtAmount(Math.round(h.avgPrice))}${currencySuffix}</div>
      </div>
      <div class="holding-figures">
        ${h.hasPrice
          ? `<div class="holding-value">${h.currency === 'USD' ? '$' : ''}${fmtAmount(Math.round(h.marketValue))}${h.currency === 'KRW' ? '원' : ''}</div>
             <div class="holding-pl ${h.pl >= 0 ? 'positive' : 'negative'}">${h.pl >= 0 ? '+' : ''}${fmtAmount(Math.round(h.pl))}${currencySuffix} (${h.plPct >= 0 ? '+' : ''}${h.plPct.toFixed(2)}%)</div>`
          : `<div class="holding-set-price">현재가 입력</div>`}
      </div>
    </div>`;
    return rowHtml + (isExpanded ? renderHoldingDetail(h) : '');
  }).join('') : '<div class="exp-empty">보유 종목이 없어요. 아래 + 버튼으로 매수를 추가해보세요.</div>';
}

/** 보유종목을 탭하면 펼쳐지는 패널: 현재가 입력 버튼과 그 종목의 매수/매도 거래내역을 보여줌. */
function renderHoldingDetail(h) {
  const txs = loadTransactions().filter(t => holdingKey(t.broker, t.accountType, t.ticker, t.name) === h.key)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  return `
    <div class="holding-detail-panel">
      <div class="holding-detail-actions">
        <button type="button" class="btn small ghost holding-set-price-btn" data-key="${escapeHtml(h.key)}">${h.hasPrice ? '현재가 수정' : '현재가 입력'}</button>
        <button type="button" class="btn small ghost holding-add-tx-btn" data-key="${escapeHtml(h.key)}">+ 거래 추가</button>
      </div>
      <div class="holding-tx-list">
        ${txs.map(tx => `
          <div class="tx-row" data-id="${tx.id}">
            <span class="tx-type-tag ${tx.type}">${tx.type === 'buy' ? '매수' : '매도'}</span>
            <div class="tx-main">
              <div class="tx-sub">${tx.date} · ${fmtAmount(tx.quantity)}주 × ${fmtAmount(tx.price)}${tx.currency === 'USD' ? '$' : '원'}</div>
            </div>
            <div class="tx-amount">${fmtAmount(Math.round(tx.quantity * tx.price))} ${tx.currency}</div>
          </div>`).join('')}
      </div>
    </div>`;
}

let expandedHoldingKey = null;

document.getElementById('holdings-summary').addEventListener('click', (e) => {
  if (e.target.closest('#cash-balance-row')) openCashBalanceModal();
});

function openCashBalanceModal() {
  document.getElementById('cash-balance-input').value = loadCashBalance() || '';
  openModal('modal-cash-balance');
}
document.getElementById('cash-balance-cancel-btn').addEventListener('click', () => closeModal('modal-cash-balance'));
document.getElementById('cash-balance-save-btn').addEventListener('click', () => {
  const amount = Number(document.getElementById('cash-balance-input').value) || 0;
  saveCashBalance(amount);
  closeModal('modal-cash-balance');
  renderHoldingsView();
  toast('예수금을 저장했습니다');
});

document.getElementById('holdings-list').addEventListener('click', (e) => {
  const priceBtn = e.target.closest('.holding-set-price-btn');
  if (priceBtn) { openCurrentPriceModal(priceBtn.dataset.key); return; }
  const addTxBtn = e.target.closest('.holding-add-tx-btn');
  if (addTxBtn) {
    const key = addTxBtn.dataset.key;
    const h = computeHoldings(loadTransactions()).find(x => x.key === key);
    openTxModal(null, h ? { broker: h.broker, accountType: h.accountType, ticker: h.ticker, name: h.name, currency: h.currency } : null);
    return;
  }
  const txRow = e.target.closest('.tx-row');
  if (txRow) { openTxModal(txRow.dataset.id); return; }
  const row = e.target.closest('.holding-row');
  if (row) {
    const key = row.dataset.key;
    expandedHoldingKey = expandedHoldingKey === key ? null : key;
    renderHoldingsView();
  }
});

function openCurrentPriceModal(key) {
  const holdings = computeHoldings(loadTransactions());
  const h = holdings.find(x => x.key === key);
  if (!h) return;
  const prices = loadCurrentPrices();
  const existing = prices[key];
  document.getElementById('current-price-key').value = key;
  document.getElementById('current-price-label').textContent = (h.name || h.ticker) + ' (' + h.broker + ' · ' + h.accountType + ')';
  document.getElementById('current-price-input').value = existing ? existing.price : '';
  document.getElementById('current-price-currency-label').textContent = h.currency;
  openModal('modal-current-price');
}

document.getElementById('current-price-cancel-btn').addEventListener('click', () => closeModal('modal-current-price'));

document.getElementById('current-price-save-btn').addEventListener('click', () => {
  const key = document.getElementById('current-price-key').value;
  const price = Number(document.getElementById('current-price-input').value);
  if (!price) { toast('현재가를 입력해주세요'); return; }
  const prices = loadCurrentPrices();
  const holdings = computeHoldings(loadTransactions());
  const h = holdings.find(x => x.key === key);
  prices[key] = { price, currency: h ? h.currency : 'KRW', updatedAt: Date.now() };
  saveCurrentPrices(prices);
  closeModal('modal-current-price');
  renderHoldingsView();
  toast('현재가를 저장했습니다');
});

let dividendYear = todayStr().slice(0, 4);
let dividendSelectedMonth = null; // 'MM' | null

document.getElementById('dividend-prev-year').addEventListener('click', () => {
  dividendYear = String(Number(dividendYear) - 1);
  dividendSelectedMonth = null;
  renderDividendView();
});
document.getElementById('dividend-next-year').addEventListener('click', () => {
  dividendYear = String(Number(dividendYear) + 1);
  dividendSelectedMonth = null;
  renderDividendView();
});
document.getElementById('dividend-clear-month-btn').addEventListener('click', () => {
  dividendSelectedMonth = null;
  renderDividendView();
});

function dateToYm(dateStr) { return Number(dateStr.slice(0, 4)) * 12 + Number(dateStr.slice(5, 7)); }
function ymToYearMonth(ym) {
  const year = Math.floor((ym - 1) / 12);
  const month = ym - year * 12;
  return { year, month };
}

/** 한 종목의 실제 배당 기록(날짜순) 중 마지막 두 건의 간격(개월)을 그 종목의 배당 주기로 봄
    (분기배당=3, 반기=6, 연배당=12 등 과거에 실제로 지급된 패턴을 그대로 읽어옴). 기록이
    1건뿐이면 주기를 알 수 없으므로 예상하지 않음. */
function detectDividendCycleMonths(sortedTickerDivs) {
  if (sortedTickerDivs.length < 2) return null;
  const last = sortedTickerDivs[sortedTickerDivs.length - 1];
  const prev = sortedTickerDivs[sortedTickerDivs.length - 2];
  const gap = dateToYm(last.date) - dateToYm(prev.date);
  return gap > 0 ? gap : null;
}

/** 실제 지급 기록(미래 예상치는 제외)을 종목별로 묶어서, 오늘 이후의 미래 배당을 "이전 주기와
    같은 금액"으로 예상함. 예상은 항상 오늘 이전 달의 실제 기록만을 근거로 하고(아직 안 지난
    달은 예상하지 않음), 종목별 배당 주기(분기/반기/연 등)에 맞는 달에만 생성함. */
function computeProjectedDividends(allDividends) {
  const byKey = {};
  allDividends.filter(d => !d.projected).forEach(d => {
    const key = d.broker + '|' + d.ticker;
    (byKey[key] = byKey[key] || []).push(d);
  });
  const todayYm = dateToYm(todayStr());
  const horizonYm = todayYm + 24; // 넉넉히 2년치까지 미리 생성해둠
  const projected = [];
  Object.values(byKey).forEach(list => {
    const sorted = list.slice().sort((a, b) => a.date.localeCompare(b.date));
    const cycle = detectDividendCycleMonths(sorted);
    if (!cycle) return;
    const last = sorted[sorted.length - 1];
    let ym = dateToYm(last.date) + cycle;
    while (ym <= horizonYm) {
      if (ym > todayYm) {
        const { year, month } = ymToYearMonth(ym);
        projected.push({
          id: 'projected_' + last.id + '_' + ym,
          broker: last.broker, accountType: last.accountType, ticker: last.ticker, name: last.name,
          date: `${year}-${String(month).padStart(2, '0')}-01`,
          amount: last.amount, currency: last.currency, memo: '',
          projected: true,
        });
      }
      ym += cycle;
    }
  });
  return projected;
}

/** 통화가 섞여 있으면(KRW/USD 등) 막대 하나로 단순 합산할 수 없으므로, 전부 그 날 환율로
    원화 환산해서 하나의 그래프로 합침. 환율 조회 실패분은 0원으로 처리(그래프가 깨지지 않게). */
async function computeMonthlyDividendChartData(entries) {
  const totals = new Array(12).fill(0);
  const hasProjected = new Array(12).fill(false);
  for (const d of entries) {
    let amountKrw = d.amount;
    if (d.currency !== 'KRW') {
      try { amountKrw = d.amount * (await getRateToKrw(d.currency)); }
      catch (e) { console.warn('환율 조회 실패', e); amountKrw = 0; }
    }
    const idx = Number(d.date.slice(5, 7)) - 1;
    totals[idx] += amountKrw;
    if (d.projected) hasProjected[idx] = true;
  }
  return { totals, hasProjected };
}

function renderMonthlyDividendChart(totals, hasProjected) {
  const max = Math.max(1, ...totals);
  const activeIdx = dividendSelectedMonth ? Number(dividendSelectedMonth) - 1 : -1;
  return `
    <div class="monthly-chart-section-title">월별 배당금(원화 환산)</div>
    <div class="monthly-chart-wrap">
      ${activeIdx >= 0 ? `<div class="chart-tooltip" style="left:${(activeIdx + 0.5) / 12 * 100}%">${fmtAmount(Math.round(totals[activeIdx]))}원</div>` : ''}
      <div class="monthly-chart">
        ${totals.map((amt, i) => {
          const mm = String(i + 1).padStart(2, '0');
          const isActive = dividendSelectedMonth === mm;
          const isProjected = hasProjected[i];
          const barHeight = amt > 0 ? Math.max(6, Math.round(amt / max * 100)) : 0;
          return `<div class="monthly-chart-bar-col${isActive ? ' active' : ''}${isProjected ? ' projected' : ''}" data-month="${mm}">
            <div class="monthly-chart-bar-track"><div class="monthly-chart-bar" style="height:${barHeight}%"></div></div>
            <div class="monthly-chart-label${isActive ? ' active' : ''}">${i + 1}월${isProjected ? '*' : ''}</div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
}

document.getElementById('dividend-monthly-chart').addEventListener('click', (e) => {
  const col = e.target.closest('.monthly-chart-bar-col');
  if (!col) return;
  const mm = col.dataset.month;
  dividendSelectedMonth = dividendSelectedMonth === mm ? null : mm;
  renderDividendView();
});

/** 환율 변환해서 KRW 기준 합계를 구함(환율 조회 실패분은 0원으로 처리). */
async function sumDividendsKrw(divs) {
  let total = 0;
  for (const d of divs) {
    if (d.currency === 'KRW') { total += d.amount; continue; }
    try { total += d.amount * (await getRateToKrw(d.currency)); }
    catch (e) { console.warn('환율 조회 실패', e); }
  }
  return total;
}

/** 같은 종목 + 같은 날짜로 들어온 배당은 (여러 계좌에서 같은 날 받은 경우) 하나의 행으로 묶어서 보여줌. */
function groupDividendsForDisplay(divs) {
  const groups = {};
  const order = [];
  divs.forEach(d => {
    const key = (d.ticker || d.name) + '|' + d.date;
    if (!groups[key]) { groups[key] = []; order.push(key); }
    groups[key].push(d);
  });
  return order.map(key => groups[key]);
}

let lastDividendGroups = {};

async function renderDividendView() {
  document.getElementById('dividend-year-label').textContent = dividendYear + '년';
  const allDivs = loadDividends();
  const yearActualDivs = allDivs.filter(d => d.date.startsWith(dividendYear));
  const yearProjectedDivs = computeProjectedDividends(allDivs).filter(d => d.date.startsWith(dividendYear));

  const [actualTotalKrw, projectedTotalKrw] = await Promise.all([
    sumDividendsKrw(yearActualDivs), sumDividendsKrw(yearProjectedDivs),
  ]);
  const grandTotalKrw = actualTotalKrw + projectedTotalKrw;

  document.getElementById('dividend-summary').innerHTML = `
    <div class="dividend-total-value">${fmtAmount(Math.round(grandTotalKrw))}원</div>
    ${projectedTotalKrw ? `<div class="dividend-total-breakdown">
      <div class="dividend-total-breakdown-row muted"><span>예상 배당금 ⓘ</span><span>${fmtAmount(Math.round(projectedTotalKrw))}원</span></div>
    </div>` : ''}`;

  const combinedForChart = [...yearActualDivs, ...yearProjectedDivs];
  if (combinedForChart.length) {
    const { totals, hasProjected } = await computeMonthlyDividendChartData(combinedForChart);
    document.getElementById('dividend-monthly-chart').innerHTML = renderMonthlyDividendChart(totals, hasProjected);
  } else {
    document.getElementById('dividend-monthly-chart').innerHTML = '<div class="exp-empty">이 해에는 배당 기록이 없어요.</div>';
  }

  const filtered = dividendSelectedMonth
    ? combinedForChart.filter(d => d.date.slice(5, 7) === dividendSelectedMonth)
    : yearActualDivs;
  const sorted = filtered.slice().sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));

  document.getElementById('dividend-list-title').textContent = dividendSelectedMonth
    ? `${dividendYear}년 ${Number(dividendSelectedMonth)}월 배당내역`
    : `${dividendYear}년 전체 배당내역`;
  document.getElementById('dividend-clear-month-btn').classList.toggle('hidden', !dividendSelectedMonth);

  const groups = groupDividendsForDisplay(sorted);
  lastDividendGroups = {};
  const list = document.getElementById('dividend-list');
  list.innerHTML = groups.length ? groups.map(g => {
    const first = g[0];
    const label = first.name || first.ticker || '?';
    const initial = label.trim().slice(0, 1);
    const iconColor = colorForHoldingKey(first.ticker || first.name);
    if (g.length === 1) {
      return `<div class="dividend-row${first.projected ? ' projected' : ''}" data-id="${first.id}">
        <div class="dividend-row-icon" style="background:${iconColor}">${escapeHtml(initial)}</div>
        <div class="tx-main">
          <div>${escapeHtml(label)}${first.projected ? ' <span class="projected-tag">예상</span>' : ''}</div>
          <div class="tx-sub">${first.date}${first.projected ? '경 (예상)' : ''} · ${escapeHtml(first.broker)}${first.memo ? ' · ' + escapeHtml(first.memo) : ''}</div>
        </div>
        <div class="tx-amount">${fmtAmount(first.amount)} ${first.currency}</div>
      </div>`;
    }
    const groupKey = (first.ticker || first.name) + '|' + first.date;
    lastDividendGroups[groupKey] = g;
    const totalAmt = g.reduce((s, d) => s + d.amount, 0);
    return `<div class="dividend-row dividend-group-row" data-group-key="${escapeHtml(groupKey)}">
      <div class="dividend-row-icon" style="background:${iconColor}">${escapeHtml(initial)}</div>
      <div class="tx-main">
        <div>${escapeHtml(label)}</div>
        <div class="tx-sub">${first.date} · 계좌 ${g.length}개</div>
      </div>
      <div class="tx-amount">${fmtAmount(totalAmt)} ${first.currency}</div>
    </div>`;
  }).join('') : '<div class="exp-empty">아래 + 버튼으로 배당 수령 내역을 추가해보세요.</div>';
}

function renderDividendTab() {
  renderDivGroupTabs();
  document.getElementById('div-view-holdings').classList.toggle('hidden', divGroup !== 'holdings');
  document.getElementById('div-view-dividends').classList.toggle('hidden', divGroup !== 'dividends');
  if (divGroup === 'holdings') renderHoldingsView();
  else renderDividendView();
}

document.getElementById('dividend-list').addEventListener('click', (e) => {
  const groupRow = e.target.closest('.dividend-group-row');
  if (groupRow) { openDividendGroupDetail(groupRow.dataset.groupKey); return; }
  const row = e.target.closest('.dividend-row');
  if (!row) return;
  if (row.classList.contains('projected')) { openDividendModalFromProjection(row.dataset.id); return; }
  openDividendModal(row.dataset.id);
});

/** 같은 종목·같은 날짜에 여러 계좌에서 배당을 받은 경우, 그 세부 내역(계좌별 금액)을 보여주는 바텀시트. */
function openDividendGroupDetail(groupKey) {
  const records = lastDividendGroups[groupKey];
  if (!records || !records.length) return;
  const first = records[0];
  document.getElementById('dividend-group-detail-title').textContent = first.name || first.ticker;
  document.getElementById('dividend-group-detail-subtitle').textContent =
    records.map(r => r.broker + (r.accountType ? ' · ' + r.accountType : '')).join('  +  ');
  document.getElementById('dividend-group-detail-rows').innerHTML = records
    .slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .map(r => `
      <div class="dividend-group-detail-row" data-id="${r.id}">
        <span class="dividend-group-detail-date">${r.date}</span>
        <span class="dividend-group-detail-broker">${escapeHtml(r.broker)}${r.accountType ? ' · ' + escapeHtml(r.accountType) : ''}</span>
        <span class="dividend-group-detail-amount">${fmtAmount(r.amount)} ${r.currency}</span>
      </div>`).join('');
  openModal('modal-dividend-group-detail');
}
document.getElementById('dividend-group-detail-rows').addEventListener('click', (e) => {
  const row = e.target.closest('.dividend-group-detail-row');
  if (!row) return;
  closeModal('modal-dividend-group-detail');
  openDividendModal(row.dataset.id);
});
document.getElementById('dividend-group-detail-close-btn').addEventListener('click', () => closeModal('modal-dividend-group-detail'));

/** 예상(아직 안 받은) 배당 행을 누르면, 그 종목·금액을 그대로 채운 "새 배당 추가" 모달을 열어서
    실제로 받으면 날짜만 확인하고 바로 저장할 수 있게 함. */
function openDividendModalFromProjection(projId) {
  const p = computeProjectedDividends(loadDividends()).find(x => x.id === projId);
  if (!p) return;
  document.getElementById('dividend-modal-title').textContent = '배당 확정';
  document.getElementById('dividend-id').value = '';
  document.getElementById('dividend-delete-btn').classList.add('hidden');
  document.getElementById('dividend-date').value = p.date;
  document.getElementById('dividend-broker').value = p.broker;
  document.getElementById('dividend-account-type').value = p.accountType || '일반';
  document.getElementById('dividend-ticker').value = p.ticker || '';
  document.getElementById('dividend-name').value = p.name || '';
  document.getElementById('dividend-amount').value = p.amount;
  document.getElementById('dividend-currency').value = p.currency || 'KRW';
  document.getElementById('dividend-memo').value = '';
  openModal('modal-dividend');
}
document.getElementById('btn-add-dividend-tab').addEventListener('click', () => {
  if (divGroup === 'holdings') openModal('modal-tx-add-choice');
  else openDividendModal(null);
});
document.getElementById('tx-add-choice-cancel-btn').addEventListener('click', () => closeModal('modal-tx-add-choice'));
document.getElementById('tx-add-choice-manual').addEventListener('click', () => {
  closeModal('modal-tx-add-choice');
  openTxModal(null);
});
document.getElementById('tx-add-choice-screenshot').addEventListener('click', () => {
  closeModal('modal-tx-add-choice');
  document.getElementById('tx-screenshot-photo-input').click();
});

/* -------- 거래내역(매수/매도) 모달 -------- */

let txType = 'buy';
document.getElementById('tx-type-toggle').addEventListener('click', (e) => {
  const btn = e.target.closest('.type-toggle-btn');
  if (!btn) return;
  txType = btn.dataset.type;
  document.querySelectorAll('#tx-type-toggle .type-toggle-btn').forEach(b => b.classList.toggle('active', b === btn));
});

function openTxModal(id, prefill) {
  const isNew = !id;
  document.getElementById('tx-modal-title').textContent = isNew ? '거래 추가' : '거래 수정';
  document.getElementById('tx-id').value = id || '';
  document.getElementById('tx-delete-btn').classList.toggle('hidden', isNew);

  let tx = { date: todayStr(), broker: '토스', accountType: '일반', ticker: '', name: '', type: 'buy', quantity: '', price: '', currency: 'KRW', memo: '' };
  if (!isNew) tx = loadTransactions().find(x => x.id === id) || tx;
  else if (prefill) tx = { ...tx, ...prefill };

  txType = tx.type;
  document.querySelectorAll('#tx-type-toggle .type-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.type === txType));

  document.getElementById('tx-date').value = tx.date;
  document.getElementById('tx-broker').value = tx.broker;
  document.getElementById('tx-account-type').value = tx.accountType || '일반';
  document.getElementById('tx-ticker').value = tx.ticker || '';
  document.getElementById('tx-name').value = tx.name || '';
  document.getElementById('tx-quantity').value = tx.quantity || '';
  document.getElementById('tx-price').value = tx.price || '';
  document.getElementById('tx-currency').value = tx.currency || 'KRW';
  document.getElementById('tx-memo').value = tx.memo || '';
  openModal('modal-tx');
}

document.getElementById('tx-cancel-btn').addEventListener('click', () => closeModal('modal-tx'));

document.getElementById('tx-save-btn').addEventListener('click', () => {
  const id = document.getElementById('tx-id').value;
  const date = document.getElementById('tx-date').value;
  const broker = document.getElementById('tx-broker').value;
  const accountType = document.getElementById('tx-account-type').value;
  const ticker = document.getElementById('tx-ticker').value.trim();
  const name = document.getElementById('tx-name').value.trim();
  const quantity = Number(document.getElementById('tx-quantity').value);
  const price = Number(document.getElementById('tx-price').value);
  const currency = document.getElementById('tx-currency').value;
  const memo = document.getElementById('tx-memo').value.trim();

  if (!name && !ticker) { toast('종목코드나 종목명을 입력해주세요'); return; }
  if (!quantity) { toast('수량을 입력해주세요'); return; }
  if (!price) { toast('단가를 입력해주세요'); return; }

  const txs = loadTransactions();
  let tx = txs.find(x => x.id === id);
  if (!tx) {
    tx = { id: uid(), createdAt: Date.now() };
    txs.push(tx);
  }
  Object.assign(tx, { date, broker, accountType, ticker, name, type: txType, quantity, price, currency, memo });
  saveTransactions(txs);
  closeModal('modal-tx');
  renderDividendTab();
  toast('저장했습니다');
});

document.getElementById('tx-delete-btn').addEventListener('click', () => {
  const id = document.getElementById('tx-id').value;
  if (!id) return;
  if (!confirm('이 거래를 삭제할까요?')) return;
  saveTransactions(loadTransactions().filter(x => x.id !== id));
  closeModal('modal-tx');
  renderDividendTab();
  toast('삭제했습니다');
});

/* -------- 거래내역 스크린샷으로 가져오기 -------- */

const TX_SCREENSHOT_ANALYSIS_PROMPT = `당신은 증권사 앱에서 캡처한 스크린샷을 분석하는 도우미입니다. 스크린샷은 아래 두 종류 중 하나이며, 사진에 보이는 모든 개별 항목을 빠짐없이 JSON으로 추출하세요.

(A) 거래내역/체결내역: 날짜별로 개별 매수/매도 체결이 나열된 화면. 이 경우 각 항목을 아래 필드로:
- kind: "transaction"
- date: "YYYY-MM-DD" 형식. 연도가 안 보이면 올해(${todayStr().slice(0, 4)})로 추정하세요.
- ticker: 종목코드(보이면), 안 보이면 빈 문자열
- name: 종목명
- type: "buy"(매수/체결 매수) 또는 "sell"(매도/체결 매도)
- quantity: 체결 수량(숫자만)
- price: 체결 단가(숫자만, 콤마 제거)
- currency: "KRW" 또는 "USD"(원화 표시면 KRW, 달러면 USD)

(B) 보유종목 현황: 개별 거래 날짜 없이 종목별 보유수량 + 평가금액 + 손익(금액)만 보이는 화면("내 주식", "보유종목" 등). 이 경우 각 종목을 아래 필드로:
- kind: "holding"
- ticker: 종목코드(보이면), 안 보이면 빈 문자열
- name: 종목명
- quantity: 보유수량(숫자만)
- marketValue: 평가금액(현재가치, 숫자만, 콤마 제거)
- profitLossAmount: 손익 금액(숫자만, 손실이면 음수로)
- currency: "KRW" 또는 "USD"(원화 표시면 KRW, 달러면 USD)

반드시 아래 형식의 순수 JSON만 응답하세요(설명 텍스트 없이):
{"entries": [{"kind":"transaction","date":"2026-12-01","ticker":"005930","name":"삼성전자","type":"buy","quantity":10,"price":77000,"currency":"KRW"}, {"kind":"holding","ticker":"","name":"대한항공","quantity":427,"marketValue":12660550,"profitLossAmount":3523011,"currency":"KRW"}]}`;

/** "보유종목 현황" 화면(개별 거래 날짜 없이 수량+평가금액+손익만 보이는 스크린샷)에서 뽑아낸 항목은
    평단가/현재가를 몰라서 그대로 거래로 저장할 수 없음. 평가금액과 손익으로 역산해서(매입원가 =
    평가금액 - 손익, 평단가 = 매입원가/수량, 현재가 = 평가금액/수량) 지금 한 번에 "매수"한 것처럼
    만들고, 동시에 현재가도 같이 채워서 손익이 바로 보이게 함. */
function normalizeScreenshotTxEntry(e) {
  if (e && e.kind === 'holding') {
    const quantity = Number(e.quantity);
    const marketValue = Number(e.marketValue);
    if (!quantity || !marketValue) return null;
    const pl = Number(e.profitLossAmount) || 0;
    const totalCost = marketValue - pl;
    return {
      kind: 'holding',
      date: todayStr(), type: 'buy',
      ticker: e.ticker || '', name: e.name || '',
      quantity, price: Math.round(totalCost / quantity),
      currentPrice: Math.round(marketValue / quantity),
      currency: e.currency === 'USD' ? 'USD' : 'KRW',
    };
  }
  return {
    kind: 'transaction',
    date: e && e.date || todayStr(),
    type: e && e.type === 'sell' ? 'sell' : 'buy',
    ticker: e && e.ticker || '', name: e && e.name || '',
    quantity: Number(e && e.quantity), price: Number(e && e.price),
    currency: e && e.currency === 'USD' ? 'USD' : 'KRW',
  };
}

async function analyzeScreenshotsForTx(files) {
  const settings = loadSettings();
  if (!settings.groqApiKey) throw new Error('설정에서 Groq API 키를 먼저 입력해주세요');
  const resizedList = [];
  for (const file of files) resizedList.push(await resizeImageToDataUrlCapped(file, 1400, 0.85));
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.groqApiKey },
    body: JSON.stringify({
      model: settings.groqVisionModel || DEFAULT_GROQ_VISION_MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: TX_SCREENSHOT_ANALYSIS_PROMPT },
          ...resizedList.map(url => ({ type: 'image_url', image_url: { url } })),
        ],
      }],
      temperature: 0.1,
      reasoning_effort: 'none',
      max_tokens: 4096,
    }),
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error('AI 분석 요청 실패 (' + res.status + ') ' + errBody.slice(0, 120));
  }
  const data = await res.json();
  const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw new Error('AI 응답이 비어있습니다');
  const parsed = extractJsonFromAiText(text);
  const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return rawEntries
    .map(normalizeScreenshotTxEntry)
    .filter(e => e && e.quantity && e.price && (e.name || e.ticker));
}

let pendingTxScreenshotEntries = [];

function renderTxScreenshotReviewRows() {
  const wrap = document.getElementById('tx-screenshot-review-rows');
  wrap.innerHTML = pendingTxScreenshotEntries.map((e, i) => `
    <div class="review-row" data-idx="${i}">
      <input type="checkbox" class="review-check" ${e.include ? 'checked' : ''}>
      <div class="review-fields">
        ${e.kind === 'holding' ? `<div class="review-hint">보유종목 현황에서 인식 · 평단가·현재가 자동 계산됨 (현재가 ${fmtAmount(e.currentPrice)} ${e.currency})</div>` : ''}
        <input type="date" class="review-date" value="${escapeHtml(e.date || todayStr())}">
        <select class="review-type">
          <option value="buy"${e.type === 'buy' ? ' selected' : ''}>매수</option>
          <option value="sell"${e.type === 'sell' ? ' selected' : ''}>매도</option>
        </select>
        <input type="text" class="review-ticker" value="${escapeHtml(e.ticker || '')}" placeholder="종목코드">
        <input type="text" class="review-name" value="${escapeHtml(e.name || '')}" placeholder="종목명">
        <input type="number" class="review-quantity" value="${e.quantity}" placeholder="수량">
        <input type="number" class="review-price" value="${e.price}" placeholder="단가(평단가)">
        <select class="review-currency">
          <option value="KRW"${e.currency !== 'USD' ? ' selected' : ''}>KRW</option>
          <option value="USD"${e.currency === 'USD' ? ' selected' : ''}>USD</option>
        </select>
      </div>
    </div>`).join('');
}

document.getElementById('tx-screenshot-review-rows').addEventListener('change', (e) => {
  const row = e.target.closest('.review-row');
  if (!row) return;
  const idx = Number(row.dataset.idx);
  const entry = pendingTxScreenshotEntries[idx];
  if (e.target.classList.contains('review-check')) entry.include = e.target.checked;
  else if (e.target.classList.contains('review-date')) entry.date = e.target.value;
  else if (e.target.classList.contains('review-type')) entry.type = e.target.value;
  else if (e.target.classList.contains('review-ticker')) entry.ticker = e.target.value;
  else if (e.target.classList.contains('review-name')) entry.name = e.target.value;
  else if (e.target.classList.contains('review-quantity')) entry.quantity = Number(e.target.value);
  else if (e.target.classList.contains('review-price')) entry.price = Number(e.target.value);
  else if (e.target.classList.contains('review-currency')) entry.currency = e.target.value;
});

document.getElementById('tx-screenshot-photo-input').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (!files.length) return;
  try {
    toast('스크린샷 분석 중...', 10000);
    const entries = await analyzeScreenshotsForTx(files);
    if (!entries.length) { toast('인식된 거래가 없어요. 다른 스크린샷으로 시도해주세요', 4000); return; }
    pendingTxScreenshotEntries = entries.map(x => ({ ...x, include: true }));
    renderTxScreenshotReviewRows();
    openModal('modal-tx-screenshot-review');
    toast(`${entries.length}건 인식했어요. 확인 후 추가해주세요`, 3000);
  } catch (err) {
    toast('⚠️ ' + err.message, 6000);
  }
});

document.getElementById('tx-screenshot-cancel-btn').addEventListener('click', () => closeModal('modal-tx-screenshot-review'));

document.getElementById('tx-screenshot-confirm-btn').addEventListener('click', () => {
  const broker = document.getElementById('tx-screenshot-broker').value;
  const accountType = document.getElementById('tx-screenshot-account-type').value;
  const toAdd = pendingTxScreenshotEntries.filter(e => e.include && e.quantity && e.price);
  if (!toAdd.length) { toast('추가할 항목을 선택해주세요'); return; }
  const txs = loadTransactions();
  const prices = loadCurrentPrices();
  toAdd.forEach(e => {
    const currency = e.currency === 'USD' ? 'USD' : 'KRW';
    txs.push({
      id: uid(), createdAt: Date.now(),
      date: e.date, broker, accountType, ticker: e.ticker || '', name: e.name || '',
      type: e.type === 'sell' ? 'sell' : 'buy', quantity: e.quantity, price: e.price,
      currency, memo: '',
    });
    if (e.kind === 'holding' && e.currentPrice) {
      const key = holdingKey(broker, accountType, e.ticker, e.name);
      prices[key] = { price: e.currentPrice, currency, updatedAt: Date.now() };
    }
  });
  saveTransactions(txs);
  saveCurrentPrices(prices);
  closeModal('modal-tx-screenshot-review');
  renderDividendTab();
  toast(`${toAdd.length}건을 추가했습니다`);
});

/* -------- 배당내역 모달 -------- */

function openDividendModal(id) {
  const isNew = !id;
  document.getElementById('dividend-modal-title').textContent = isNew ? '배당 추가' : '배당 수정';
  document.getElementById('dividend-id').value = id || '';
  document.getElementById('dividend-delete-btn').classList.toggle('hidden', isNew);

  let d = { date: todayStr(), broker: '토스', accountType: '일반', ticker: '', name: '', amount: '', currency: 'KRW', memo: '' };
  if (!isNew) d = loadDividends().find(x => x.id === id) || d;

  document.getElementById('dividend-date').value = d.date;
  document.getElementById('dividend-broker').value = d.broker;
  document.getElementById('dividend-account-type').value = d.accountType || '일반';
  document.getElementById('dividend-ticker').value = d.ticker || '';
  document.getElementById('dividend-name').value = d.name || '';
  document.getElementById('dividend-amount').value = d.amount || '';
  document.getElementById('dividend-currency').value = d.currency || 'KRW';
  document.getElementById('dividend-memo').value = d.memo || '';
  openModal('modal-dividend');
}

document.getElementById('dividend-cancel-btn').addEventListener('click', () => closeModal('modal-dividend'));

document.getElementById('dividend-save-btn').addEventListener('click', () => {
  const id = document.getElementById('dividend-id').value;
  const date = document.getElementById('dividend-date').value;
  const broker = document.getElementById('dividend-broker').value;
  const accountType = document.getElementById('dividend-account-type').value;
  const ticker = document.getElementById('dividend-ticker').value.trim();
  const name = document.getElementById('dividend-name').value.trim();
  const amount = Number(document.getElementById('dividend-amount').value);
  const currency = document.getElementById('dividend-currency').value;
  const memo = document.getElementById('dividend-memo').value.trim();

  if (!name && !ticker) { toast('종목코드나 종목명을 입력해주세요'); return; }
  if (!amount) { toast('금액을 입력해주세요'); return; }

  const divs = loadDividends();
  let d = divs.find(x => x.id === id);
  if (!d) {
    d = { id: uid(), createdAt: Date.now() };
    divs.push(d);
  }
  Object.assign(d, { date, broker, accountType, ticker, name, amount, currency, memo });
  saveDividends(divs);
  closeModal('modal-dividend');
  renderDividendTab();
  toast('저장했습니다');
});

document.getElementById('dividend-delete-btn').addEventListener('click', () => {
  const id = document.getElementById('dividend-id').value;
  if (!id) return;
  if (!confirm('이 배당 내역을 삭제할까요?')) return;
  saveDividends(loadDividends().filter(x => x.id !== id));
  closeModal('modal-dividend');
  renderDividendTab();
  toast('삭제했습니다');
});

/* ================================ 설정 ================================ */

document.getElementById('btn-settings').addEventListener('click', () => {
  const s = loadSettings();
  document.getElementById('settings-groq-key').value = s.groqApiKey || '';
  openModal('modal-settings');
});
document.getElementById('settings-close-btn').addEventListener('click', () => closeModal('modal-settings'));
document.getElementById('settings-save-btn').addEventListener('click', () => {
  const s = loadSettings();
  s.groqApiKey = document.getElementById('settings-groq-key').value.trim();
  saveSettings(s);
  closeModal('modal-settings');
  toast('설정을 저장했습니다');
});

/* ================================ 초기화 ================================ */

renderLedgerTab();
renderDividendTab();
