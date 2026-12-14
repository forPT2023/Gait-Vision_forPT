const GUIDE_SECTIONS = [
  {
    id: 'shooting',
    title: '撮影・解析の準備',
    content: `
      <p>カメラを固定し、頭から足先まで画面に収めます。明るい場所で、対象者の前を他の人が通らないようにしてください。</p>
      <ul>
        <li>前額面は正面、矢状面は真横から撮影します。真横の動画では、カメラに近い側を確認してください。</li>
        <li>動画では、立ち止まりや方向転換を除いた歩行区間を選びます。</li>
        <li>前回と比較するときは、撮影方向・履物・補助具などの条件を合わせます。</li>
      </ul>
      <p>解析後は映像、マーカー、接地候補を照合してください。接地候補は結果画面で訂正できます。「接地候補をすべて外す」で付け直せます。</p>`
  },
  {
    id: 'walking',
    title: '歩行の指標',
    content: `
      <dl>
        <dt>歩行速度</dt><dd>実測距離を、動画上で指定した区間の通過時間で割ります。距離と通過時刻がなければ未計測です。</dd>
        <dt>ケイデンス</dt><dd>映像から推定した接地のうち、連続して姿勢が採れ、左右が交互に接地した区間から1分あたりの歩数を推定します。接地候補を全部足した数とは異なります。</dd>
        <dt>ステップ時間の対称性</dt><dd>前額面では、連続した歩行内で左→右と右→左を各2区間以上確認し、方向ごとに同じ件数を使います。方向別の平均時間で、短い方を長い方で割った割合を表示します。</dd>
        <dt>骨盤側方傾斜（CSV）</dt><dd>映像上で左右の股関節を結ぶ線が、映像の水平から傾く大きさです。</dd>
        <dt>体幹側方傾斜</dt><dd>映像上で左右の肩の中点と左右の股関節の中点を結ぶ線が、映像の鉛直から傾く大きさです。カメラの傾きの影響を受けます。</dd>
      </dl>`
  },
  {
    id: 'angles',
    title: '矢状面の角度',
    content: `
      <p>映像面に投影された姿勢点から角度を推定します。真横から撮影してください。</p>
      <dl>
        <dt>膝屈曲角</dt><dd>伸展時を0°として表示します。検出できた角度の最大・最小と屈曲の振れ幅を、有効な歩行周期の中で求めます。遮蔽の少ないカメラ側を優先し、反対側は参考値として表示します。立脚期と遊脚期は区別しません。</dd>
        <dt>体幹–大腿角</dt><dd>肩・股関節・膝の3点から推定する参考角度です。体幹の傾きの影響を受けます。</dd>
        <dt>下腿–足部角</dt><dd>膝・足首・足先の3点から推定する参考角度です。動画では、設定した撮影側の足首・足先の動きを映像から確認し、位置を補正します。位置の判定が一致しないフレームは未計測になります。撮影位置は対象者の左右で選んでください。</dd>
        <dt>骨盤前後傾</dt><dd>この撮影方法では算出できません。</dd>
      </dl>`
  },
  {
    id: 'quality',
    title: '未計測と比較',
    content: `
      <p>「未計測」は、姿勢点や接地候補が足りず、その値を求められなかったことを示します。0°のような計測値と区別しています。</p>
      <p>結果の品質欄で採用フレーム数、評価に使えた時間の割合、最長欠測時間を確認できます。フレームが一部に集中している動画では、採用フレームが多くても解析時間を十分にカバーしていないことがあります。関節が隠れる場合はカメラ位置や明るさを調整してください。推定した値だけで歩行状態を判定せず、映像と合わせて評価してください。</p>`
  }
];

export function buildGuideHtml() {
  return `<div class="gv-guide-container">
    <nav class="gv-tab-nav" role="tablist" aria-label="指標ガイドの項目">${GUIDE_SECTIONS.map((section, index) => `
      <button type="button" id="gv-tab-${section.id}" class="gv-tab-btn${index === 0 ? ' active' : ''}"
        role="tab" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}"
        aria-controls="gv-panel-${section.id}" data-tab="${section.id}">${section.title}</button>`).join('')}
    </nav>
    <div class="gv-tab-content">${GUIDE_SECTIONS.map((section, index) => `
      <section class="gv-tab-panel${index === 0 ? ' active' : ''}" id="gv-panel-${section.id}"
        role="tabpanel" aria-labelledby="gv-tab-${section.id}" tabindex="0" ${index === 0 ? '' : 'hidden'}>
        <h3 class="gv-panel-title">${section.title}</h3>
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
