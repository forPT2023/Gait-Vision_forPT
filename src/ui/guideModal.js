const GUIDE_SECTIONS = [
  {
    id: 'shooting',
    title: '撮影',
    content: `
      <p>カメラを水平に固定し、明るい場所で頭から足先まで収めます。対象者以外の人が画面に入らないようにします。</p>
      <p><strong>前額面は正面か背面、矢状面は真横</strong>から撮影します。前回と比べるときは、撮影方向・履物・補助具をそろえます。</p>`
  },
  {
    id: 'analysis',
    title: '解析',
    content: `
      <p>動画を選び、撮影した方向に合わせて前額面か矢状面を選びます。真横から撮った動画では、カメラに近い側を<strong>対象者の左・右</strong>で指定します。</p>
      <p>立ち止まりや方向転換が映っているときは、歩いている区間を選んで解析します。歩行速度を求めるときは、測った距離と、動画でその区間に入った時刻・出た時刻を入力します。</p>`
  },
  {
    id: 'results',
    title: '結果',
    content: `
      <p>結果画面で、骨格や接地の印を元動画と見比べます。接地を直すには、足が床に着くところで一時停止し、左か右を指定します。</p>
      <p>前額面で目視計測を始める場合は、左右の接地を順に指定します。足が隠れたり歩行が途切れたりしたところで区切ります。</p>
      <p><strong>未計測</strong>は、値を出すのに必要な情報が足りなかったことを示します。足元が長く見えないときは、カメラ位置や明るさを見直してください。結果は映像と合わせて確認し、診断の代わりには使わないでください。</p>`
  },
  {
    id: 'metrics',
    title: '指標',
    content: `
      <p><strong>歩行速度</strong>は実測距離を通過時間で割った平均です。</p>
      <p><strong>ケイデンス</strong>は、左右が交互に接地した区間から求める1分あたりの歩数です。<strong>ステップ時間の左右対称性</strong>は、前額面で左→右と右→左の間隔を各2回以上確認できたときに出ます。100%に近いほど左右の時間差が小さくなります。</p>
      <p><strong>体幹・骨盤の側方傾斜</strong>は正面の映像から求めます。カメラの傾きは数値に影響します。骨盤の前後傾は計測できません。</p>
      <p><strong>膝屈曲角</strong>は膝を伸ばした状態を0°とします。真横の映像では手前側を優先し、奥側の角度や体幹–大腿角・下腿–足部角は参考値として扱います。</p>`
  }
];

export function buildGuideHtml() {
  return `<div class="gv-guide-container">
    <nav class="gv-tab-nav" role="tablist" aria-label="ガイドの項目">${GUIDE_SECTIONS.map((section, index) => `
      <button type="button" id="gv-tab-${section.id}" class="gv-tab-btn${index === 0 ? ' active' : ''}"
        role="tab" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}"
        aria-controls="gv-panel-${section.id}" data-tab="${section.id}">${section.title}</button>`).join('')}
    </nav>
    <div class="gv-tab-content">${GUIDE_SECTIONS.map((section, index) => `
      <section class="gv-tab-panel${index === 0 ? ' active' : ''}" id="gv-panel-${section.id}"
        role="tabpanel" aria-labelledby="gv-tab-${section.id}" tabindex="0" ${index === 0 ? '' : 'hidden'}>
        ${section.content}
      </section>`).join('')}</div>
  </div>`;
}

const openGuides = new WeakMap();

export function openGuideModal({ documentRef }) {
  const modal = documentRef.getElementById('guide-modal');
  if (!modal || openGuides.has(modal)) return;
  const content = modal.querySelector('#guide-modal-body');
  const close = modal.querySelector('#btn-guide-close');
  const heading = modal.querySelector('h2');
  const main = documentRef.getElementById('main-app');
  if (!content || !close) return;
  if (heading) {
    heading.id ||= 'guide-title';
    modal.setAttribute('aria-labelledby', heading.id);
  }
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  if (!content.dataset.initialized) {
    content.innerHTML = buildGuideHtml();
    content.dataset.initialized = 'true';
    initTabs(content);
  }

  const previous = documentRef.activeElement;
  const overflow = documentRef.body.style.overflow;
  const mainInert = main?.inert;
  function keyHandler(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeGuideModal({ documentRef });
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...modal.querySelectorAll('button:not([tabindex="-1"]), [role="tabpanel"]:not([hidden])')];
    const first = items[0];
    const last = items.at(-1);
    if (event.shiftKey && documentRef.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && documentRef.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
  openGuides.set(modal, { previous, overflow, mainInert, keyHandler });
  modal.classList.add('show');
  modal.addEventListener('keydown', keyHandler);
  documentRef.body.style.overflow = 'hidden';
  if (main) main.inert = true;
  close.focus();
}

export function closeGuideModal({ documentRef }) {
  const modal = documentRef.getElementById('guide-modal');
  const state = modal && openGuides.get(modal);
  if (!state) return;
  openGuides.delete(modal);
  modal.classList.remove('show');
  modal.removeEventListener('keydown', state.keyHandler);
  documentRef.body.style.overflow = state.overflow;
  const main = documentRef.getElementById('main-app');
  if (main) main.inert = state.mainInert;
  state.previous?.focus();
}

function initTabs(container) {
  const buttons = [...container.querySelectorAll('.gv-tab-btn')];
  const panels = [...container.querySelectorAll('.gv-tab-panel')];
  function select(index) {
    buttons.forEach((button, i) => {
      const active = index === i;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      panels[i].hidden = !active;
      panels[i].classList.toggle('active', active);
    });
  }
  buttons.forEach((button, index) => {
    button.addEventListener('click', () => select(index));
    button.addEventListener('keydown', event => {
      const keyboardIndex = {
        ArrowLeft: (index - 1 + buttons.length) % buttons.length,
        ArrowRight: (index + 1) % buttons.length, Home: 0, End: buttons.length - 1
      }[event.key];
      if (keyboardIndex === undefined) return;
      event.preventDefault();
      select(keyboardIndex);
      buttons[keyboardIndex].focus();
    });
  });
}
