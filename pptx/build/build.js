// EKS Hybrid Nodes 설명자료 생성 스크립트 (구조화된 발표자료: 테마 + 레이아웃 + placeholder + 섹션)
// 사용법: cd pptx/build && npm install && npm run build
// 디자인·QA 가이드: .claude/skills/pptx/SKILL.md (anthropics/skills, Apache-2.0)
const path = require("path");
const PptxGenJS = require("pptxgenjs");
const { applyTheme } = require(path.join(__dirname, "..", "..", ".claude", "skills", "pptx", "scripts", "apply_theme.js"));

const IMG = (f) => path.join(__dirname, "..", "..", "images", f);
const OUT = path.join(__dirname, "..", "EKS-Hybrid-Nodes.pptx");

// ---------- 테마: 색은 여기 한 곳에서만 바꾸면 덱 전체에 반영 ----------
const FONT = "Apple SD Gothic Neo";
const MONO = "Menlo";
const THEME = {
  name: "EKS Hybrid Nodes",
  headFontFace: FONT,
  bodyFontFace: FONT,
  colors: {
    dk1: "1A2233",     // 본문·제목 텍스트
    lt1: "FFFFFF",     // 배경
    dk2: "0E1726",     // 표지·섹션 어두운 배경
    lt2: "F5F7FA",     // 연한 면
    accent1: "FF9900", // AWS 오렌지 (주 강조)
    accent2: "00A3A1", // 온프레미스 / 하이브리드 (청록)
    accent3: "2F6FEB",
    accent4: "7B61FF",
    accent5: "1AAE6F",
    accent6: "E5487A",
    hlink: "2F6FEB",
    folHlink: "7B61FF",
  },
};

const pptx = new PptxGenJS();
pptx.layout = "LAYOUT_WIDE"; // 13.33 x 7.5 in
pptx.title = "Amazon EKS Hybrid Nodes";
pptx.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };

const SC = pptx.SchemeColor;
// 테마에 없는 중립색만 hex 로 둔다
const C = {
  bg: SC.text2,
  navy: SC.text1,
  text: SC.text1,
  white: SC.background1,
  gray: SC.background2,
  orange: SC.accent1,
  teal: SC.accent2,
  blue: SC.accent3,
  purple: SC.accent4,
  green: SC.accent5,
  pink: SC.accent6,
  navy2: "3B4A63",
  red: "E5484D",
  line: "E3E8EF",
  sub: "6B778C",
  muted: "AEB8C7",
};
// 장별 강조색
const ACCENT = { "01": C.orange, "02": C.blue, "03": C.teal, "04": C.purple, "05": C.green, "06": C.pink, "07": C.blue, "08": C.orange };
const SECTION_NAME = {
  "01": "개요", "02": "아키텍처", "03": "네트워크 설계", "04": "보안 / IAM",
  "05": "CNI 와 Cilium", "06": "노드 수명주기", "07": "운영", "08": "도입 가이드",
};
// pptxgenjs 는 옵션 객체를 제자리에서 바꾸므로 그림자는 매번 새로 만든다 (색은 hex 만 가능)
const shadow = () => ({ type: "outer", color: THEME.colors.dk1, opacity: 0.1, blur: 6, offset: 1.5, angle: 90 });

// ---------- 레이아웃 (defineSlideMaster = 레이아웃 1개) ----------
const FOOTER = () => ({ text: { text: "Amazon EKS Hybrid Nodes", options: { x: 0.5, y: 7.03, w: 6, h: 0.3, fontSize: 9, color: C.sub, margin: 0 } } });
const SLIDE_NO = () => ({ x: 12.2, y: 7.03, w: 0.63, h: 0.3, fontSize: 10, bold: true, color: C.sub, align: "right", margin: 0 });
const PH = (name, type, o) => ({ placeholder: { options: { name, type, margin: 0, align: "left", ...o }, text: "" } });
const PH_TITLE = () => PH("title", "title", { x: 0.5, y: 0.3, w: 10.2, h: 0.8, fontSize: 32, bold: true, color: C.navy, valign: "middle" });
const PH_CHAPTER = () => PH("chapter", "body", { x: 10.8, y: 0.45, w: 2.03, h: 0.4, fontSize: 11, color: C.sub, align: "right", valign: "middle" });

pptx.defineSlideMaster({
  title: "Title",
  background: { color: THEME.colors.dk2 },
  objects: [
    PH("title", "title", { x: 0.9, y: 2.15, w: 8.5, h: 1.8, fontSize: 48, bold: true, color: C.white, valign: "top" }),
    PH("subtitle", "body", { x: 0.9, y: 4.05, w: 8.5, h: 0.5, fontSize: 20, color: "D5DCE6", valign: "middle" }),
  ],
});
pptx.defineSlideMaster({
  title: "Section",
  background: { color: THEME.colors.dk2 },
  objects: [
    PH("number", "body", { x: 0.82, y: 2.05, w: 4, h: 1.6, fontSize: 96, bold: true, color: C.white, valign: "top" }),
    PH("title", "title", { x: 0.9, y: 4.0, w: 9, h: 0.9, fontSize: 40, bold: true, color: C.white, valign: "top" }),
    PH("body", "body", { x: 0.9, y: 4.95, w: 9, h: 0.6, fontSize: 16, color: C.muted, valign: "top" }),
  ],
});
pptx.defineSlideMaster({
  title: "Title Only",
  background: { color: THEME.colors.lt1 },
  objects: [PH_TITLE(), PH_CHAPTER(), FOOTER()],
  slideNumber: SLIDE_NO(),
});
pptx.defineSlideMaster({
  title: "Title and Subtitle",
  background: { color: THEME.colors.lt1 },
  objects: [
    PH_TITLE(), PH_CHAPTER(),
    PH("subtitle", "body", { x: 0.5, y: 1.05, w: 12.33, h: 0.4, fontSize: 14, color: C.sub, valign: "middle" }),
    FOOTER(),
  ],
  slideNumber: SLIDE_NO(),
});
pptx.defineSlideMaster({
  title: "Closing",
  background: { color: THEME.colors.dk2 },
  objects: [PH("title", "title", { x: 0.9, y: 1.3, w: 8, h: 1.0, fontSize: 48, bold: true, color: C.white, valign: "middle" })],
});

let pageNo = 0;
let cur = { num: "", accent: C.orange };
let curSection = "표지";
let objN = 0;

// 슬라이드 생성 + 공통 규칙 (isTextBox, objectName, 그림자 복사)
function newSlide(masterName) {
  const s = pptx.addSlide({ masterName, sectionTitle: curSection });
  pageNo++;
  const name = (kind, o) => o.objectName || `${kind} ${++objN}`;
  const addText = s.addText.bind(s), addShape = s.addShape.bind(s), addTable = s.addTable.bind(s), addImage = s.addImage.bind(s);
  s.addText = (t, o = {}) => addText(t, o.placeholder ? o : { isTextBox: true, ...o, objectName: name("Text", o) });
  s.addShape = (type, o = {}) => addShape(type, { ...o, ...(o.shadow ? { shadow: { ...o.shadow } } : {}), objectName: name("Shape", o) });
  s.addTable = (rows, o = {}) => addTable(rows, { ...o, objectName: name("Table", o) });
  s.addImage = (o = {}) => addImage({ ...o, objectName: name("Image", o) });
  return s;
}

function base(title, subtitle) {
  const s = newSlide(subtitle ? "Title and Subtitle" : "Title Only");
  s.addText(title, { placeholder: "title" });
  if (subtitle) s.addText(subtitle, { placeholder: "subtitle" });
  if (cur.num) {
    s.addText([
      { text: cur.num + "  ", options: { bold: true, color: cur.accent } },
      { text: SECTION_NAME[cur.num] },
    ], { placeholder: "chapter" });
  }
  return s;
}

function decoCircles(s, color) {
  s.addShape(pptx.ShapeType.ellipse, { x: 8.6, y: -1.6, w: 6.4, h: 6.4, fill: { color, transparency: 88 }, line: { color, transparency: 100 } });
  s.addShape(pptx.ShapeType.ellipse, { x: 10.4, y: 3.6, w: 4.2, h: 4.2, fill: { color: C.white, transparency: 100 }, line: { color, width: 1.5, transparency: 40 } });
  s.addShape(pptx.ShapeType.ellipse, { x: 9.6, y: 6.1, w: 0.45, h: 0.45, fill: { color }, line: { color } });
}

function section(num, title, desc) {
  cur = { num, accent: ACCENT[num] || C.orange };
  curSection = `${num} ${SECTION_NAME[num]}`;
  pptx.addSection({ title: curSection });
  const a = cur.accent;
  const s = newSlide("Section");
  decoCircles(s, a);
  s.addText("CHAPTER", { x: 0.9, y: 1.7, w: 4, h: 0.4, fontSize: 14, bold: true, color: a, charSpacing: 4, margin: 0 });
  s.addText(num, { placeholder: "number" });
  s.addText(title, { placeholder: "title" });
  if (desc) s.addText(desc, { placeholder: "body" });
  return s;
}

// items: string | [string, level]
function bullets(s, items, o = {}) {
  const fs = Math.max(o.fontSize || 16, 14);
  const arr = items.map((it, i) => {
    const [t, lv] = Array.isArray(it) ? it : [it, 0];
    return {
      text: t,
      options: {
        bullet: lv === 0 ? { indent: 16 } : { code: "2013", indent: 16 },
        indentLevel: lv,
        fontSize: fs - lv * 2,
        color: lv === 0 ? C.text : C.sub,
        paraSpaceAfter: 8,
        breakLine: i < items.length - 1,
      },
    };
  });
  s.addText(arr, { x: o.x ?? 0.5, y: o.y ?? 1.6, w: o.w ?? 12.33, h: o.h ?? 5.25, valign: "top", margin: 0 });
}

function table(s, rows, o = {}) {
  const fs = Math.max(o.fontSize || 13, 12);
  const none = { type: "none" };
  const hline = { type: "solid", pt: 0.75, color: C.line };
  const data = rows.map((r, i) =>
    r.map((cell, j) => ({
      text: String(cell),
      options:
        i === 0
          ? { bold: true, color: C.white, fill: { color: C.navy }, fontSize: fs, align: "center", border: [none, none, none, none] }
          : { color: C.text, bold: j === 0, fill: { color: i % 2 === 0 ? C.gray : C.white }, fontSize: fs, border: [none, none, hline, none] },
    }))
  );
  s.addTable(data, {
    x: o.x ?? 0.5,
    y: o.y ?? 1.6,
    w: o.w ?? 12.33,
    colW: o.colW,
    valign: "middle",
    margin: [0.05, 0.1, 0.05, 0.1],
    rowH: o.rowH,
  });
}

// 다이어그램 박스 (레이블은 가운데 정렬)
function box(s, x, y, w, h, text, fill = C.gray, o = {}) {
  const light = fill === C.gray || fill === C.white;
  s.addShape(pptx.ShapeType.roundRect, {
    x, y, w, h, rectRadius: 0.1,
    fill: { color: light ? C.white : fill },
    line: { color: o.line || (light ? C.line : fill), width: 1 },
    shadow: shadow(),
  });
  s.addText(text, {
    x, y, w, h, fontSize: Math.max(o.fontSize || 12, 11), bold: !!o.bold,
    color: o.color || (light ? C.text : C.white),
    align: "center", valign: o.valign || "middle", margin: 4,
  });
}

function group(s, x, y, w, h, label, color = C.navy2) {
  s.addShape(pptx.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.12, fill: { color, transparency: 94 }, line: { color, width: 1, transparency: 40 } });
  const lw = Math.min(w - 0.3, 0.35 + label.length * 0.13);
  s.addShape(pptx.ShapeType.roundRect, { x: x + 0.15, y: y - 0.17, w: lw, h: 0.34, rectRadius: 0.17, fill: { color }, line: { color } });
  s.addText(label, { x: x + 0.15, y: y - 0.17, w: lw, h: 0.34, fontSize: 11, bold: true, color: C.white, align: "center", valign: "middle", margin: 0 });
}

function arrow(s, x1, y1, x2, y2, label, o = {}) {
  const flipH = x2 < x1, flipV = y2 < y1;
  s.addShape(pptx.ShapeType.line, {
    x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.001, h: Math.abs(y2 - y1) || 0.001,
    flipH, flipV,
    line: { color: o.color || "8A96A8", width: o.width || 1.5, dashType: o.dash ? "dash" : "solid", endArrowType: "triangle", beginArrowType: o.both ? "triangle" : undefined },
  });
  if (label) {
    s.addText(label, {
      x: (x1 + x2) / 2 - 1.5 + (o.dx || 0), y: (y1 + y2) / 2 - 0.35 + (o.dy || 0), w: 3, h: 0.3,
      fontSize: 10, bold: true, color: o.color || C.navy2, align: "center",
    });
  }
}

// 강조 상자: 연한 배경 + 원형 아이콘
function callout(s, text, o = {}) {
  const y = o.y ?? 6.25, h = o.h ?? 0.65;
  const col = o.color || cur.accent;
  s.addShape(pptx.ShapeType.roundRect, { x: 0.5, y, w: 12.33, h, rectRadius: 0.1, fill: { color: col, transparency: 90 }, line: { color: col, transparency: 60, width: 1 } });
  const d = 0.36;
  s.addShape(pptx.ShapeType.ellipse, { x: 0.72, y: y + (h - d) / 2, w: d, h: d, fill: { color: col }, line: { color: col } });
  s.addText(o.icon || "!", { x: 0.72, y: y + (h - d) / 2, w: d, h: d, fontSize: 13, bold: true, color: C.white, align: "center", valign: "middle", margin: 0 });
  s.addText(text, { x: 1.25, y, w: 11.4, h, fontSize: Math.max(o.fontSize || 14, 13), color: C.navy, valign: "middle", margin: 0 });
}

// 카드: 흰 배경 + 그림자 + 색 원 아이콘(번호) – 덱 전체의 반복 모티프
function card(s, x, y, w, h, title, body, o = {}) {
  const col = o.color || cur.accent;
  s.addShape(pptx.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.12, fill: { color: C.white }, line: { color: C.line, width: 0.75 }, shadow: shadow() });
  const d = 0.5;
  s.addShape(pptx.ShapeType.ellipse, { x: x + 0.25, y: y + 0.25, w: d, h: d, fill: { color: col }, line: { color: col } });
  s.addText(o.num || "✓", { x: x + 0.25, y: y + 0.25, w: d, h: d, fontSize: 13, bold: true, color: C.white, align: "center", valign: "middle", margin: 0 });
  s.addText(title, { x: x + 0.9, y: y + 0.25, w: w - 1.1, h: d, fontSize: o.titleSize || 17, bold: true, color: C.navy, valign: "middle", margin: 0 });
  if (body) {
    const items = Array.isArray(body) ? body : null;
    s.addText(
      items ? items.map((t, i) => ({ text: t, options: { bullet: { indent: 13 }, paraSpaceAfter: 6, breakLine: i < items.length - 1 } })) : body,
      { x: x + 0.25, y: y + 0.95, w: w - 0.5, h: h - 1.1, fontSize: Math.max(o.fontSize || 14, 13), color: C.text, valign: "top", margin: 0 }
    );
  }
}

// 이미지 프레임
function framedImage(s, file, x, y, w) {
  const h = w * (756 / 1344);
  s.addShape(pptx.ShapeType.roundRect, { x: x - 0.08, y: y - 0.08, w: w + 0.16, h: h + 0.16, rectRadius: 0.1, fill: { color: C.white }, line: { color: C.line, width: 0.75 }, shadow: shadow() });
  s.addImage({ path: IMG(file), x, y, w, h, altText: file });
}

function notes(s, t) { s.addNotes(t); }

// =====================================================================
// 표지
// =====================================================================
pptx.addSection({ title: curSection });
{
  const s = newSlide("Title");
  decoCircles(s, C.orange);
  s.addShape(pptx.ShapeType.ellipse, { x: 7.6, y: 2.2, w: 2.4, h: 2.4, fill: { color: C.teal, transparency: 80 }, line: { color: C.teal, transparency: 100 } });
  s.addShape(pptx.ShapeType.roundRect, { x: 0.9, y: 1.55, w: 3.3, h: 0.42, rectRadius: 0.21, fill: { color: C.orange, transparency: 80 }, line: { color: C.orange } });
  s.addText("AWS · Kubernetes · Hybrid Cloud", { x: 0.9, y: 1.55, w: 3.3, h: 0.42, fontSize: 12, bold: true, color: C.orange, align: "center", valign: "middle", margin: 0 });
  s.addText([
    { text: "Amazon EKS", options: { breakLine: true } },
    { text: "Hybrid Nodes", options: { color: C.orange } },
  ], { placeholder: "title" });
  s.addText("온프레미스·엣지 서버를 관리형 EKS 컨트롤 플레인에 붙이는 방법", { placeholder: "subtitle" });
  const tags = ["아키텍처", "네트워크", "보안 / IAM", "CNI · Cilium", "운영", "도입 가이드"];
  let tx = 0.9;
  tags.forEach((t) => {
    const w = 0.5 + [...t].reduce((n, ch) => n + (/[가-힣]/.test(ch) ? 0.19 : 0.095), 0);
    s.addShape(pptx.ShapeType.roundRect, { x: tx, y: 4.9, w, h: 0.4, rectRadius: 0.2, fill: { color: C.white, transparency: 92 }, line: { color: C.muted, transparency: 50 } });
    s.addText(t, { x: tx, y: 4.9, w, h: 0.4, fontSize: 12, color: C.white, align: "center", valign: "middle", margin: 0 });
    tx += w + 0.15;
  });
  s.addText("※ 지원 OS·K8s·Cilium 버전과 애드온 호환성은 바뀔 수 있으므로 도입 전에 AWS 공식 문서를 확인하세요.", { x: 0.9, y: 6.6, w: 11, h: 0.4, fontSize: 11, color: "7F8CA0", margin: 0 });
}

// 목차
{
  const s = base("목차");
  const items = [
    ["01", "개요", "정의, 필요성, 사용 사례, 다른 옵션과 비교"],
    ["02", "아키텍처", "전체 구조, 책임 분담, 조인 흐름, 배포 패턴"],
    ["03", "네트워크 설계", "CIDR, VPN/DX, 라우팅, Pod 네트워크 3가지 방식"],
    ["04", "보안 / IAM", "노드 자격증명, Access Entry, Pod Identity / IRSA"],
    ["05", "CNI 와 Cilium", "CNI 역할·종류, eBPF, 라우팅 모드, BGP, 성능"],
    ["06", "노드 수명주기", "nodeadm install / init / upgrade / uninstall"],
    ["07", "운영", "애드온 호환성, 회선 단절, 트러블슈팅"],
    ["08", "도입 가이드", "추천 아키텍처, 체크리스트, 흔한 실수, 워크샵"],
  ];
  items.forEach(([n, t, d], i) => {
    const x = 0.5 + (i % 4) * 3.13, y = 1.6 + Math.floor(i / 4) * 2.65;
    card(s, x, y, 2.93, 2.35, t, d, { num: n, color: ACCENT[n], titleSize: 18, fontSize: 13 });
  });
}

// =====================================================================
// 01 개요
// =====================================================================
section("01", "개요", "EKS Hybrid Nodes 가 무엇이고, 어떤 문제를 해결하는가");

{
  const s = base("EKS Hybrid Nodes 란?", "AWS 리전의 관리형 컨트롤 플레인 + 고객 데이터센터의 워커 노드");
  group(s, 0.6, 1.5, 5.2, 4.4, "AWS 리전 (AWS 관리)", C.orange);
  box(s, 0.9, 2.1, 4.6, 1.5, "EKS 컨트롤 플레인\nAPI Server · etcd · Scheduler\nController Manager", C.orange, { bold: true, fontSize: 14 });
  box(s, 0.9, 3.9, 4.6, 1.2, "(선택) 클라우드 노드\nEC2 · MNG · Auto Mode · Fargate", C.gray);
  group(s, 7.5, 1.5, 5.2, 4.4, "온프레미스 / 엣지 (고객 관리)", C.teal);
  box(s, 7.8, 2.0, 4.6, 0.9, "Hybrid Node 1 – 물리 서버", C.teal);
  box(s, 7.8, 3.1, 4.6, 0.9, "Hybrid Node 2 – VMware VM", C.teal);
  box(s, 7.8, 4.2, 4.6, 0.9, "Hybrid Node N – 엣지 서버", C.teal);
  arrow(s, 5.5, 2.85, 7.8, 2.85, "VPN / Direct Connect", { both: true });
  callout(s, "re:Invent 2024 GA · K8s 버전은 EKS 지원 버전과 동일 · 컨트롤 플레인은 AWS가, 하드웨어·OS·네트워크는 고객이 관리", { y: 6.15 });
  notes(s, "핵심: 컨트롤 플레인은 리전에 있고, 워커 노드만 고객 DC 에 있다. 그래서 리전과의 상시 연결이 전제다.");
}

{
  const s = base("왜 필요한가?", "고객 고민과 Hybrid Nodes 의 해결 방식");
  table(s, [
    ["고객 고민", "Hybrid Nodes 로 해결"],
    ["온프레미스 K8s 직접 운영 부담 (etcd 백업, 컨트롤 플레인 업그레이드, HA)", "컨트롤 플레인을 EKS 가 관리"],
    ["데이터 주권·규제로 워크로드가 사내에 있어야 함", "워크로드·데이터는 온프레미스, 관리 계층만 AWS"],
    ["공장·매장·병원 등 저지연 처리", "현장 서버에서 Pod 실행"],
    ["이미 투자한 서버 / GPU 자산", "기존 하드웨어를 그대로 노드로 사용"],
    ["클라우드·온프레미스 도구 분리", "하나의 EKS 클러스터·하나의 API 로 통합 운영"],
    ["점진적 클라우드 마이그레이션", "같은 클러스터 안에서 워크로드를 이동"],
  ], { colW: [6.5, 5.83], fontSize: 13, rowH: 0.62 });
}

{
  const s = base("대표 사용 사례");
  const cases = [
    ["모던화", "레거시 VM 워크로드를 컨테이너로 전환하되 당장은 DC 에 유지"],
    ["규제·데이터 레지던시", "금융·공공·의료 – 데이터는 국내 DC, 관리 계층은 AWS"],
    ["엣지 / 제조", "공장 라인 비전 검사, MES 연동, 매장 POS 등 저지연 처리"],
    ["GPU / AI 추론", "사내 GPU 서버를 EKS 노드로 편입해 추론 워크로드 실행"],
    ["버스트 확장", "평시 온프레미스, 피크 시 같은 클러스터의 클라우드 노드로 확장"],
  ];
  cases.forEach(([t, d], i) => {
    const x = 0.5 + (i % 3) * 4.18, y = 1.65 + Math.floor(i / 3) * 2.65;
    card(s, x, y, 3.97, 2.4, t, d, { num: "0" + (i + 1), fontSize: 14 });
  });
  card(s, 0.5 + 2 * 4.18, 1.65 + 2.65, 3.97, 2.4, "공통점", "컨트롤 플레인은 AWS 가 관리하고,\n워크로드와 데이터는 고객 데이터센터에 둔다", { color: C.navy2, fontSize: 14 });
}

{
  const s = base("AWS 하이브리드 컨테이너 옵션 비교");
  table(s, [
    ["구분", "EKS Hybrid Nodes", "EKS on Outposts", "EKS Anywhere", "EKS (리전)"],
    ["컨트롤 플레인 위치", "AWS 리전", "리전(확장) 또는 Outposts(로컬)", "고객 DC", "AWS 리전"],
    ["컨트롤 플레인 관리", "AWS", "AWS", "고객", "AWS"],
    ["워커 하드웨어", "고객 보유 서버", "AWS Outposts 랙", "고객 보유 서버", "EC2"],
    ["리전 연결", "상시 필요", "확장: 필요 / 로컬: 단절 허용", "불필요 (에어갭 가능)", "-"],
    ["과금", "노드 vCPU-시간 + 클러스터", "Outposts + 클러스터", "구독 (선택)", "클러스터 + EC2"],
    ["적합한 경우", "기존 서버 + 관리형 CP", "AWS 하드웨어를 DC 에", "완전 단절 / 에어갭", "클라우드 네이티브"],
  ], { colW: [2.2, 2.6, 2.7, 2.5, 2.33], fontSize: 12, rowH: 0.6 });
  callout(s, "판단 기준: \"리전과 안정적인 상시 연결이 가능한가?\" – 장시간 단절이 일상적이라면 EKS Anywhere 를 고려", { y: 6.0 });
}

{
  const s = base("핵심 구성요소 한눈에 보기");
  table(s, [
    ["구성요소", "역할"],
    ["EKS 클러스터 (Remote Network)", "remoteNodeNetworks / remotePodNetworks 로 온프레미스 노드·Pod 대역 선언"],
    ["하이브리드 연결 (VPN / DX)", "온프레미스 ↔ EKS VPC 프라이빗 IP 통신"],
    ["Hybrid Nodes IAM Role", "온프레미스 노드의 AWS 자격증명 (EC2 인스턴스 프로파일 대체)"],
    ["자격증명 공급자", "SSM 하이브리드 활성화 또는 IAM Roles Anywhere (X.509)"],
    ["Access Entry (HYBRID_LINUX)", "위 Role 을 클러스터 노드로 인가"],
    ["nodeadm", "kubelet / containerd 등을 설치하고 클러스터에 조인하는 CLI"],
    ["CNI (Cilium)", "하이브리드 노드 Pod 네트워킹 – VPC CNI 는 하이브리드 노드 미지원"],
  ], { colW: [3.8, 8.53], fontSize: 13, rowH: 0.6 });
}

{
  const s = base("지원 범위 요약", "작성 시점 기준 – 반드시 최신 문서 확인");
  table(s, [
    ["항목", "내용"],
    ["Kubernetes 버전", "Amazon EKS 지원 버전과 동일 (표준·확장 지원 포함)"],
    ["OS", "Amazon Linux 2023(온프레미스 VM), Ubuntu 20.04/22.04/24.04, RHEL 8/9, Bottlerocket(VMware)"],
    ["아키텍처", "x86_64, ARM64"],
    ["자격증명", "SSM 하이브리드 활성화, IAM Roles Anywhere"],
    ["CNI", "Cilium (AWS 빌드 차트 v1.17.x / v1.18.x) – Calico 는 동작하지만 AWS 지원 대상 아님"],
    ["인증 모드", "API 또는 API_AND_CONFIG_MAP (Access Entry 필수)"],
    ["미지원 / 제약", "VPC CNI, EBS CSI 등 EC2 전용 기능, Security Groups for Pods, Windows 노드, Karpenter/CA"],
    ["과금", "클러스터 시간 요금 + 하이브리드 노드 vCPU-시간 (구간별 단가) + VPN/DX/전송 요금"],
  ], { colW: [2.8, 9.53], fontSize: 13, rowH: 0.56 });
}

// =====================================================================
// 02 아키텍처
// =====================================================================
section("02", "아키텍처", "전체 구조 · 책임 분담 · 조인 흐름 · 트래픽 흐름 · 배포 패턴");

{
  const s = base("전체 아키텍처");
  group(s, 0.4, 1.45, 6.6, 5.4, "AWS 리전", C.orange);
  box(s, 0.7, 1.95, 2.9, 1.0, "EKS 컨트롤 플레인\n(AWS 관리 계정)", C.orange, { bold: true });
  box(s, 3.9, 1.95, 2.8, 1.0, "AWS 서비스\nSSM · STS · ECR · S3\nCloudWatch · Roles Anywhere", C.gray, { fontSize: 11 });
  group(s, 0.7, 3.2, 6.0, 3.4, "고객 VPC (10.0.0.0/16)", C.navy2);
  box(s, 0.95, 3.75, 2.6, 0.8, "클러스터 ENI", C.navy2);
  box(s, 3.85, 3.75, 2.6, 0.8, "클라우드 노드 (선택)\nVPC CNI · 웹훅", C.gray, { fontSize: 11 });
  box(s, 0.95, 4.85, 2.6, 0.8, "ALB / NLB (선택)", C.gray);
  box(s, 3.85, 4.85, 2.6, 1.5, "Transit Gateway\n/ VGW", C.purple, { bold: true });
  arrow(s, 2.15, 2.95, 2.15, 3.75);
  group(s, 8.0, 1.45, 4.9, 5.4, "온프레미스 DC / 엣지", C.teal);
  box(s, 8.3, 1.95, 4.3, 0.8, "코어 라우터 / 방화벽", C.navy2);
  box(s, 8.3, 3.05, 4.3, 1.5, "Hybrid Node 1\nkubelet · containerd · kube-proxy · Cilium\nPods 10.85.0.0/25", C.teal, { fontSize: 11 });
  box(s, 8.3, 4.8, 4.3, 1.5, "Hybrid Node 2\nkubelet · containerd · kube-proxy · Cilium\nPods 10.85.0.128/25", C.teal, { fontSize: 11 });
  arrow(s, 6.45, 5.6, 8.3, 2.35, "VPN / DX", { both: true, width: 2.5, color: C.purple, dx: 0.4 });
  s.addText("Remote Node Network 10.80.0.0/16", { x: 8.3, y: 6.35, w: 4.3, h: 0.35, fontSize: 10, color: C.teal, align: "center" });
  notes(s, "컨트롤 플레인은 AWS 관리 계정에 있고, 고객 VPC 의 클러스터 ENI 를 통해 고객 네트워크와 통신한다. 하이브리드 노드는 VPC 밖이므로 VPN/DX → TGW → VPC 경로가 필요하다.");
}

{
  const s = base("아키텍처 핵심 포인트");
  const pts = [
    ["클러스터 ENI", "컨트롤 플레인은 AWS 관리 계정에 있고, 고객 VPC 의 클러스터 ENI(Cross-account ENI)로 고객 네트워크와 통신"],
    ["라우팅 경로", "노드는 VPC 밖에 있으므로 VPN/DX → TGW/VGW → VPC 서브넷 라우트 테이블까지 경로가 필요"],
    ["Remote Network", "클러스터에 선언한 Remote Node / Pod CIDR 로 가는 트래픽은 VPC 라우팅을 따름"],
    ["임시 자격증명", "노드는 SSM 또는 IAM Roles Anywhere 로 받은 임시 IAM 자격증명으로 API 서버에 인증"],
    ["노드 레이블", "eks.amazonaws.com/compute-type=hybrid 가 자동으로 붙음 → 스케줄링·어피니티에 활용"],
    ["오토스케일링 없음", "MNG · Karpenter · Cluster Autoscaler 미지원 → PXE · Ansible · VMware 템플릿으로 자동화"],
  ];
  pts.forEach(([t, d], i) => {
    const x = 0.5 + (i % 3) * 4.18, y = 1.65 + Math.floor(i / 3) * 2.6;
    card(s, x, y, 3.97, 2.4, t, d, { num: "0" + (i + 1), fontSize: 13 });
  });
}

{
  const s = base("책임 분담 (Shared Responsibility)");
  const col = (x, title, color, items) => {
    s.addShape(pptx.ShapeType.rect, { x, y: 1.5, w: 5.9, h: 0.6, fill: { color }, line: { color } });
    s.addText(title, { x, y: 1.5, w: 5.9, h: 0.6, fontSize: 18, bold: true, color: C.white, align: "center" });
    items.forEach((t, i) => box(s, x, 2.25 + i * 0.62, 5.9, 0.52, t, C.gray, { fontSize: 13 }));
  };
  col(0.6, "AWS 책임", C.orange, [
    "컨트롤 플레인 가용성 / 확장",
    "etcd 백업 · 암호화",
    "컨트롤 플레인 K8s 패치 · 업그레이드",
    "nodeadm · EKS 빌드 바이너리 제공",
    "EKS 애드온 빌드 / 검증",
  ]);
  col(6.83, "고객 책임", C.teal, [
    "서버 하드웨어 · 펌웨어",
    "OS 설치 · 패치 · 하드닝",
    "VPN/DX · 방화벽 · 라우팅",
    "노드 K8s 업그레이드 (nodeadm upgrade)",
    "CNI(Cilium) 설치 · 운영",
    "스토리지(CSI) · 로드밸런서",
    "노드 용량 관리 (오토스케일링 없음)",
  ]);
}

{
  const s = base("노드 조인 흐름", "관리자 준비 4단계 → 노드에서 nodeadm 2단계 → CNI 설치");
  const steps = [
    ["①", "EKS 클러스터 생성", "remoteNode/PodNetworks 지정", C.navy2],
    ["②", "Hybrid Nodes Role", "IAM Role 생성", C.navy2],
    ["③", "Access Entry", "type = HYBRID_LINUX", C.navy2],
    ["④", "SSM 활성화", "ActivationId / Code", C.navy2],
    ["⑤", "nodeadm install", "containerd · kubelet · SSM agent ...", C.teal],
    ["⑥", "nodeadm init", "SSM 등록 → 자격증명 → DescribeCluster\n→ kubelet 인증 → Node 등록 (NotReady)", C.teal],
    ["⑦", "CNI(Cilium) 설치", "Node Ready ✅", C.orange],
  ];
  steps.forEach(([n, t, d, c], i) => {
    const x = 0.5 + i * 1.79;
    s.addShape(pptx.ShapeType.ellipse, { x: x + 0.55, y: 1.6, w: 0.6, h: 0.6, fill: { color: c }, line: { color: c } });
    s.addText(n, { x: x + 0.55, y: 1.6, w: 0.6, h: 0.6, fontSize: 14, bold: true, color: C.white, align: "center", valign: "middle" });
    box(s, x, 2.4, 1.7, 0.8, t, c, { bold: true, fontSize: 12 });
    s.addText(d, { x, y: 3.3, w: 1.7, h: 1.4, fontSize: 10, color: C.sub, align: "center", valign: "top" });
    if (i < steps.length - 1) arrow(s, x + 1.7, 2.8, x + 1.79, 2.8);
  });
  table(s, [
    ["항목", "SSM", "IAM Roles Anywhere"],
    ["노드 이름", "관리형 인스턴스 ID (mi-xxxxxxxx)", "NodeConfig 의 nodeName (인증서 CN 과 일치)"],
    ["자격증명 갱신", "SSM Agent 가 자동 갱신", "aws_signing_helper 가 자동 갱신"],
  ], { y: 4.9, colW: [2.3, 5, 5.03], fontSize: 12, rowH: 0.45 });
}

{
  const s = base("노드 내부 구성요소");
  box(s, 0.6, 1.6, 3.0, 0.8, "nodeadm\n설치 · 초기화 · 업그레이드", C.navy2, { fontSize: 11 });
  box(s, 0.6, 2.9, 3.0, 0.8, "SSM Agent /\nRoles Anywhere helper", C.navy2, { fontSize: 11 });
  box(s, 4.2, 2.9, 2.8, 0.8, "임시 자격증명 파일", C.gray);
  box(s, 7.6, 2.2, 2.6, 0.7, "aws-iam-authenticator", C.gray, { fontSize: 11 });
  box(s, 7.6, 3.6, 2.6, 0.7, "ecr-credential-provider", C.gray, { fontSize: 11 });
  box(s, 10.7, 2.9, 2.0, 0.8, "kubelet", C.orange, { bold: true });
  box(s, 10.7, 4.4, 2.0, 0.7, "containerd", C.gray);
  box(s, 7.6, 5.4, 2.6, 0.7, "kube-proxy (DS)", C.gray);
  box(s, 4.2, 5.4, 2.8, 0.7, "Cilium agent (DS)", C.teal);
  box(s, 10.7, 5.6, 2.0, 0.9, "Application\nPods", C.teal, { bold: true });
  arrow(s, 3.6, 3.3, 4.2, 3.3);
  arrow(s, 7.0, 3.2, 7.6, 2.55);
  arrow(s, 7.0, 3.4, 7.6, 3.95);
  arrow(s, 10.2, 2.55, 10.7, 3.15, "API 인증", { dy: -0.2 });
  arrow(s, 10.2, 3.95, 10.7, 3.5, "이미지 Pull", { dy: 0.45 });
  arrow(s, 11.7, 3.7, 11.7, 4.4);
  arrow(s, 11.7, 5.1, 11.7, 5.6);
  arrow(s, 7.0, 5.75, 7.6, 5.75);
  arrow(s, 10.2, 5.75, 10.7, 5.95);
  arrow(s, 2.1, 2.4, 2.1, 2.9, "", { dash: true });
}

{
  const s = base("트래픽 흐름 4가지");
  table(s, [
    ["#", "흐름", "경로", "요구사항 / 주의"],
    ["1", "노드 → 컨트롤 플레인", "443/TCP → 퍼블릭 엔드포인트(인터넷) 또는 프라이빗(VPN/DX → 클러스터 ENI)", "kubelet, kube-proxy, Cilium 이 API 호출"],
    ["2", "컨트롤 플레인 → 노드", "클러스터 ENI → VPC 라우팅 → TGW → VPN/DX → 노드:10250", "항상 프라이빗 경로. 빠지면 kubectl logs/exec 타임아웃"],
    ["3", "컨트롤 플레인 → 웹훅 Pod", "클러스터 ENI → ... → 하이브리드 Pod IP", "Pod CIDR 라우팅 필요. 불가하면 웹훅은 클라우드 노드에"],
    ["4a", "하이브리드 ↔ 하이브리드 Pod", "VXLAN 오버레이 또는 네이티브 라우팅(BGP)", "UDP 8472 (VXLAN)"],
    ["4b", "하이브리드 Pod → 클라우드/VPC", "기본: 노드 IP 로 SNAT 후 VPN/DX", "-"],
    ["4c", "클라우드 Pod / ALB → 하이브리드 Pod", "Pod IP 로 직접", "Pod CIDR 라우팅 필요 (BGP 또는 정적 라우트)"],
  ], { colW: [0.6, 2.8, 5.0, 3.93], fontSize: 12, rowH: 0.68 });
}

{
  const s = base("배포 패턴");
  const pat = [
    ["하이브리드 전용", "모든 워크로드가 온프레미스\n클라우드 노드 없음\n\nCoreDNS·웹훅도 하이브리드에서 실행\n→ Pod CIDR 라우팅이 사실상 필수", C.navy2],
    ["혼합 모드 ★ 권장 시작점", "클라우드 노드: CoreDNS 일부, 웹훅,\nAWS LBC, 모니터링 등 시스템 컴포넌트\n\n하이브리드 노드: 업무 워크로드\n→ Pod CIDR 라우팅이 없어도 운영 가능", C.orange],
    ["엣지 다중 사이트", "한 클러스터에 여러 사이트(공장/매장)\n\n사이트별 레이블\ntopology.kubernetes.io/zone=site-a\n+ 토폴로지 기반 스케줄링·트래픽 분산\n사이트별 CIDR 모두 등록", C.teal],
  ];
  pat.forEach(([t, d, c], i) => {
    card(s, 0.5 + i * 4.18, 1.65, 3.97, 5.1, t, d, { num: "ABC"[i], color: c, fontSize: 14, titleSize: 17 });
  });
}

// =====================================================================
// 03 네트워크
// =====================================================================
section("03", "네트워크 설계", "Hybrid Nodes 도입에서 가장 많은 시간이 드는 부분");

{
  const s = base("CIDR 설계", "4개 대역은 서로 겹치면 안 되고, 사내 기존 대역과도 겹치면 안 됨");
  table(s, [
    ["CIDR", "설명", "규칙", "예시"],
    ["VPC CIDR", "EKS 클러스터 VPC", "보조 CIDR 포함 중첩 금지", "10.0.0.0/16"],
    ["Remote Node Network", "하이브리드 노드 서버 IP", "RFC1918 또는 CGNAT, IPv4", "10.80.0.0/16"],
    ["Remote Pod Network", "하이브리드 Pod IP (CNI 할당)", "RFC1918 또는 CGNAT, IPv4", "10.85.0.0/16"],
    ["Service CIDR", "ClusterIP 대역", "생성 시 명시 지정 권장 (변경 불가)", "172.16.0.0/16"],
  ], { colW: [2.6, 3.4, 3.8, 2.53], fontSize: 13, rowH: 0.6 });
  bullets(s, [
    "Pod Network 크기 = 노드 수 × 노드당 블록 크기  (예: /25 × 200 노드 = /17)",
    "Remote Network 는 클러스터 생성 후에도 UpdateClusterConfig 로 변경 가능 – 사용 중인 대역 제거 주의",
    "자주 놓치는 중첩: Docker 기본 대역(172.17.0.0/16), 다른 VPC, 사무망",
  ], { y: 4.7, h: 2.0, fontSize: 14 });
}

{
  const s = base("하이브리드 연결 – VPN vs Direct Connect");
  table(s, [
    ["옵션", "특징", "권장 상황"],
    ["AWS Direct Connect", "전용선, 일관된 지연·대역폭", "프로덕션 / 대규모"],
    ["Site-to-Site VPN", "인터넷 기반 IPsec, 터널 2개(이중화)", "PoC, 소규모 엣지, DX 백업"],
    ["DX + VPN 백업", "주 회선 DX, 장애 시 VPN", "미션 크리티컬"],
    ["서드파티 SD-WAN", "EC2 기반 어플라이언스, TGW Connect", "기존 SD-WAN 표준이 있는 경우"],
  ], { colW: [3, 5.5, 3.83], fontSize: 14, rowH: 0.62 });
  bullets(s, [
    "AWS 권장치(엄격한 필수 요건은 아님): 대역폭 100 Mbps 이상, 왕복 지연 200 ms 이하",
    "VPC 측 연결 지점: VGW(단일 VPC) 또는 Transit Gateway(여러 VPC/사이트 허브 – 엔터프라이즈 권장)",
    "DX 는 기본적으로 암호화되지 않음 → 규제 환경은 MACsec 또는 DX 위 VPN",
  ], { y: 4.8, h: 1.9, fontSize: 14 });
}

{
  const s = base("VGW vs Transit Gateway");
  framedImage(s, "aws-network-arch.jpg", 1.85, 1.6, 9.6);
}

{
  const s = base("라우팅 – 세 곳을 모두 맞춰야 통신된다");
  box(s, 0.6, 1.8, 3.6, 2.2, "① EKS VPC 라우트 테이블\n(클러스터 ENI 서브넷)\n\n10.80.0.0/16 → TGW\n10.85.0.0/16 → TGW", C.navy2, { fontSize: 13 });
  box(s, 4.85, 1.8, 3.6, 2.2, "② TGW 라우트 테이블\n\n10.80/16, 10.85/16 → VPN/DX 첨부\n10.0.0.0/16 → VPC 첨부", C.purple, { fontSize: 13 });
  box(s, 9.1, 1.8, 3.6, 2.2, "③ 온프레미스 라우터\n\n10.0.0.0/16 → VPN/DX\n10.85.x.0/25 → 각 노드\n(BGP 또는 정적)", C.teal, { fontSize: 13 });
  arrow(s, 4.2, 2.9, 4.85, 2.9, "", { both: true });
  arrow(s, 8.45, 2.9, 9.1, 2.9, "", { both: true });
  bullets(s, [
    "VPN 은 BGP 동적 라우팅 권장 (정적은 장애 시 페일오버 불리)",
    "비대칭 라우팅 + 상태 기반 방화벽 → 한 방향만 허용되는 문제 주의",
    "Pod CIDR 경로가 빠지면: 웹훅 타임아웃, ALB 타깃 unhealthy, 클라우드 → 하이브리드 Pod 통신 불가",
    "Remote Node CIDR 경로가 빠지면: kubectl logs/exec 타임아웃 (노드는 Ready 로 보임)",
  ], { y: 4.4, h: 2.4, fontSize: 14 });
}

{
  const s = base("Pod 네트워크 – 3가지 구성 방식");
  framedImage(s, "hybrid-network-1.jpg", 1.85, 1.6, 9.6);
}

{
  const s = base("Pod 네트워크 3가지 방식 비교");
  table(s, [
    ["항목", "1. Direct Routing", "2. Overlay Gateway (VXLAN)", "3. Node-level Masquerade"],
    ["라우터 설정", "Pod CIDR 등록 (BGP/정적)", "노드 IP 만", "노드 IP 만"],
    ["양방향 Pod 통신", "✅", "✅ (Gateway 경유)", "❌ (아웃바운드만)"],
    ["웹훅 / ALB IP 타깃", "✅", "✅", "❌ → 클라우드 노드로"],
    ["성능", "회선 대역폭 그대로", "Gateway EC2 성능이 상한, MTU −50B", "SNAT 처리 외 오버헤드 적음"],
    ["로그 / 추적", "원본 Pod IP", "터널 내부 확인 필요", "노드 IP 만 보임"],
    ["추가 인프라", "없음", "클라우드 Gateway EC2 2대+", "없음"],
    ["네트워크팀 협의", "필요 (BGP / 방화벽)", "UDP 8472 개방", "최소"],
    ["적합", "GPU/AI, 프로덕션 ★", "라우터 변경이 어려운 환경", "PoC, 아웃바운드 위주"],
  ], { colW: [2.4, 3.3, 3.4, 3.23], fontSize: 12, rowH: 0.55 });
}

{
  const s = base("SNAT 방식 – 되는 것 / 안 되는 것", "핵심: 온프렘이 먼저 연결하면 ✅ · 클라우드가 온프렘 Pod IP 로 찾아가면 ❌");
  card(s, 0.5, 1.65, 6.0, 3.5, "되는 것 – 온프렘이 먼저 연결", [
    "S3 · RDS · ECR 접근, 학습 데이터 다운로드",
    "AMP remote_write, 로그 전송 (Push 방식)",
    "kubectl logs / exec (노드 IP 경로)",
    "온프렘 Pod → 클라우드 Pod (ClusterIP 포함)",
    "클라우드 → 온프렘 노드IP:포트 (NodePort, hostNetwork)",
  ], { num: "✓", color: C.green, fontSize: 16 });
  card(s, 6.83, 1.65, 6.0, 3.5, "안 되는 것 – Pod IP 로 찾아가야 함", [
    "웹훅 / APIService → EKS 컨트롤 플레인이 Pod IP 로 호출",
    "클라우드 Pod → 온프렘 Service (ClusterIP · DNS 이름)",
    "백엔드가 섞이면 \"가끔\" 실패 (CoreDNS 포함)",
    "ALB/NLB IP 타깃으로 온프렘 Pod 등록",
    "클라우드 쪽 Prometheus 의 scrape (Pull 방식)",
  ], { num: "✕", color: C.red, fontSize: 16 });
  callout(s, "우회는 가능하지만 운영 복잡도로 비권장 – 우회가 몇 개일 때는 SNAT, 그 이상이면 BGP 로 전환 (docs/14)", { y: 5.5, h: 0.75, color: C.red });
  notes(s, "SNAT 방식에서 VPC 는 온프렘 노드 IP 로 가는 길만 안다. 그래서 아웃바운드는 되고, 클라우드가 Pod IP 로 먼저 찾아가는 것은 모두 실패한다. NodePort 타입 서비스여도 DNS 이름으로 부르면 ClusterIP 를 거쳐 Pod IP 로 DNAT 되므로 실패한다. 웹훅류는 EC2 노드에, 모니터링 수집기는 온프렘에 두고 AMP 로 밀어 보낸다.");
}

{
  const s = base("(참고) SNAT 우회 – 온프렘 hostNetwork Ingress", "Ingress 컨트롤러도 Pod IP 로 보내므로 EC2 가 아니라 온프렘에, hostNetwork 로 배치");
  group(s, 0.6, 1.75, 4.4, 3.85, "AWS 리전 – VPC", C.orange);
  box(s, 0.9, 2.2, 3.8, 0.9, "클라우드 Pod\nsvc: onprem-ingress (ClusterIP)", C.gray, { fontSize: 12 });
  box(s, 0.9, 3.35, 3.8, 0.9, "내부 NLB (선택)\nIP 타깃: 온프렘 노드IP:443", C.gray, { fontSize: 12 });
  box(s, 0.9, 4.5, 3.8, 0.8, "웹훅류 애드온 → EC2 노드", C.navy2, { fontSize: 12 });
  group(s, 6.9, 1.75, 5.9, 3.85, "온프렘 – 하이브리드 노드", C.teal);
  box(s, 7.2, 2.2, 2.7, 2.05, "Ingress 컨트롤러\nhostNetwork · DaemonSet\n\n192.168.10.21:443\n192.168.10.22:443", C.teal, { fontSize: 12, bold: true });
  box(s, 10.4, 2.2, 2.1, 0.9, "inference Pod\n10.244.1.5", C.gray, { fontSize: 12 });
  box(s, 10.4, 3.35, 2.1, 0.9, "api Pod\n10.244.2.8", C.gray, { fontSize: 12 });
  arrow(s, 4.7, 2.65, 7.2, 2.65, "노드IP:443", { color: C.navy2 });
  arrow(s, 4.7, 3.8, 7.2, 3.8, "노드IP:443", { color: C.navy2 });
  arrow(s, 9.9, 2.65, 10.4, 2.65);
  arrow(s, 9.9, 3.8, 10.4, 3.8);
  s.addText("Ingress → Pod IP 전달은 온프렘 내부 통신 (VXLAN) 이라 OK", { x: 7.2, y: 4.55, w: 5.3, h: 0.6, fontSize: 12, color: C.sub, valign: "middle", margin: 0 });
  callout(s, "입구는 노드 IP(클라우드에서 도달 가능), 백엔드는 온프렘 내부 통신 · 네트워크팀 요청은 \"Ingress 서버 IP, TCP 443\" 하나 · 운영 복잡도로 비권장 (docs/15)", { y: 5.95, h: 0.85 });
  notes(s, "hostNetwork Pod 는 노드 IP 가 곧 Pod IP 이므로 서버IP:443 에서 요청을 받는다. 앞에 ClusterIP Service 를 두면 DNS 는 ClusterIP 를 돌려주고, 호출한 EC2 노드가 엔드포인트인 온프렘 서버 IP 로 DNAT 하므로 도달한다. Ingress 를 EC2 에 두면 백엔드 Pod IP 로 못 가고, 온프렘에 일반 Pod 로 두면 클라우드가 Ingress 를 못 찾아온다. 웹훅류는 여전히 EC2 노드에 둔다.");
}

{
  const s = base("Direct Routing vs Overlay Gateway – 상세");
  framedImage(s, "eks-hybrid-node-network.jpg", 1.85, 1.6, 9.6);
}

{
  const s = base("방화벽 포트 요구사항");
  table(s, [
    ["방향", "출발", "도착", "포트", "용도"],
    ["Outbound", "하이브리드 노드 / Pod", "EKS API 엔드포인트", "TCP 443", "kubelet, kube-proxy, CNI, in-cluster API"],
    ["Inbound", "클러스터 ENI (VPC)", "하이브리드 노드", "TCP 10250", "kubelet (logs / exec / metrics)"],
    ["Inbound", "클러스터 ENI", "하이브리드 Pod", "웹훅 포트", "Admission Webhook (443, 8443, 9443 ...)"],
    ["노드 ↔ 노드", "하이브리드 노드", "하이브리드 노드", "UDP 8472", "Cilium VXLAN"],
    ["노드 ↔ 노드", "하이브리드 노드", "하이브리드 노드", "TCP 4240, ICMP", "Cilium health"],
    ["노드 ↔ 노드", "하이브리드 노드", "하이브리드 노드", "TCP 4244", "Hubble"],
    ["노드 ↔ 라우터", "하이브리드 노드", "ToR 라우터", "TCP 179", "BGP (Direct Routing)"],
    ["Outbound", "하이브리드 노드", "AWS 서비스", "TCP 443", "SSM, STS, ECR, S3, EKS, eks-auth, Roles Anywhere"],
  ], { colW: [1.6, 2.4, 2.3, 1.8, 4.23], fontSize: 12, rowH: 0.55 });
}

{
  const s = base("클러스터 엔드포인트와 DNS");
  table(s, [
    ["방식", "노드 → API 경로", "고려사항"],
    ["Public", "온프레미스 인터넷 출구 → 퍼블릭 엔드포인트", "publicAccessCidrs 로 DC 출구 IP 만 허용"],
    ["Private", "VPN/DX → 클러스터 ENI", "사내 DNS → Route 53 Resolver 인바운드 엔드포인트로 조건부 포워딩"],
    ["Public + Private", "-", "하이브리드 노드 클러스터에서는 사용 불가 (AWS 요구사항)"],
  ], { colW: [2.2, 4.8, 5.33], fontSize: 13, rowH: 0.6 });
  bullets(s, [
    "폐쇄망: VPC Interface Endpoint(PrivateLink) + Route 53 Resolver 인바운드 엔드포인트로 AWS 서비스 이름 해석",
    "CoreDNS 는 하이브리드 노드에도 레플리카를 두어 DNS 질의가 VPN/DX 를 타지 않게",
    ["trafficDistribution: PreferClose / Topology Aware Routing", 1],
    "사내 도메인: CoreDNS forward 플러그인으로 사내 DNS 에 조건부 포워딩",
    "MTU: Site-to-Site VPN 은 PMTUD 미지원(최대 MTU 1446) → 회선 구간 TCP MSS clamping 또는 Pod MTU 고정",
  ], { y: 4.1, h: 2.8, fontSize: 14 });
}

{
  const s = base("로드밸런싱 / 인그레스");
  table(s, [
    ["요구", "방법", "AWS 지원"],
    ["AWS ALB/NLB → 하이브리드 Pod", "AWS Load Balancer Controller, target-type: ip (Pod CIDR 라우팅 필요)", "✅"],
    ["온프레미스 LB IP", "Cilium LB IPAM + BGP Control Plane (VIP 를 사내 라우터에 광고, ECMP)", "✅"],
    ["L7 라우팅 / TLS", "Cilium Ingress / Gateway API (Envoy)", "✅"],
    ["L2 네트워크", "Cilium L2 Announcement 또는 MetalLB", "❌"],
    ["기존 하드웨어 LB", "F5 CIS 등 벤더 컨트롤러, NodePort", "벤더"],
  ], { colW: [3.2, 7.4, 1.73], fontSize: 13, rowH: 0.6 });
  callout(s, "온프레미스 직접 수신: 인터넷 → 사내 ISP → 방화벽(DNAT) → VIP → Pod. AWS ELB 와 VPN/DX 를 타지 않으므로 리전 연결이 끊겨도 서비스는 계속 응답", { y: 5.3, h: 0.9 });
}

// =====================================================================
// 04 보안 / IAM
// =====================================================================
section("04", "보안 / IAM", "노드 자격증명 · Access Entry · Pod 자격증명");

{
  const s = base("권한을 3가지 질문으로 나누기");
  const q = [
    ["①", "누가 클러스터(K8s API)에 들어오고\n무엇을 할 수 있나?", "Access Entry\n+ Access Policy / RBAC", C.navy2],
    ["②", "Pod 가 AWS API 를\n어떤 권한으로 호출하나?", "EKS Pod Identity\n또는 IRSA", C.orange],
    ["③", "노드 자체는 어떻게\nAWS 자격증명을 얻나?", "SSM 하이브리드 활성화\n또는 IAM Roles Anywhere", C.teal],
  ];
  q.forEach(([n, t, a, c], i) => {
    const y = 1.6 + i * 1.75;
    s.addShape(pptx.ShapeType.ellipse, { x: 0.6, y: y + 0.2, w: 1.0, h: 1.0, fill: { color: c }, line: { color: c } });
    s.addText(n, { x: 0.6, y: y + 0.2, w: 1.0, h: 1.0, fontSize: 26, bold: true, color: C.white, align: "center", valign: "middle" });
    box(s, 1.9, y, 5.6, 1.4, t, C.gray, { fontSize: 15 });
    arrow(s, 7.5, y + 0.7, 8.3, y + 0.7);
    box(s, 8.3, y, 4.4, 1.4, a, c, { fontSize: 15, bold: true });
  });
}

{
  const s = base("노드 자격증명 – SSM vs IAM Roles Anywhere", "EC2 인스턴스 프로파일이 없는 온프레미스 서버를 위한 두 가지 방법");
  table(s, [
    ["비교", "SSM 하이브리드 활성화", "IAM Roles Anywhere"],
    ["사전 요건", "없음 (AWS 만으로 가능)", "사내 PKI 또는 AWS Private CA"],
    ["노드 이름", "mi-xxxxxxxx 자동 부여", "NodeConfig nodeName (인증서 CN 과 일치 필수, 64자 이하)"],
    ["부가 기능", "Session Manager, Run Command, Patch Manager", "없음 (자격증명만)"],
    ["비밀 관리", "Activation Code (만료·등록 수 제한)", "노드별 개인키 (TPM/HSM 보관 가능)"],
    ["대규모", "1,000대 초과 시 고급 인스턴스 티어(유료)", "인증서 발급 자동화 필요"],
    ["권장", "PKI 가 없는 조직, 빠른 시작", "PKI 보유 조직, 인증서 기반 신원 관리"],
  ], { colW: [2.2, 5.0, 5.13], fontSize: 13, rowH: 0.6 });
  callout(s, "Roles Anywhere: 신뢰 정책의 RoleSessionName = 인증서 CN 조건으로 노드 사칭 차단 · Profile 에 acceptRoleSessionName 활성화 필수", { y: 6.0 });
}

{
  const s = base("Hybrid Nodes IAM Role – 최소 권한");
  table(s, [
    ["권한", "용도"],
    ["eks:DescribeCluster (클러스터 ARN 한정)", "nodeadm 이 엔드포인트 / CA / Service CIDR 조회"],
    ["eks:ListAccessEntries (클러스터 ARN 한정)", "nodeadm init 사전 검증 – 없으면 403 으로 실패"],
    ["AmazonEC2ContainerRegistryPullOnly", "ECR 이미지 Pull"],
    ["AmazonSSMManagedInstanceCore (SSM)", "SSM Agent 동작"],
    ["ssm:DeregisterManagedInstance (태그 조건)", "nodeadm uninstall 시 등록 해제"],
    ["eks-auth:AssumeRoleForPodIdentity (선택)", "Pod Identity Agent 사용 시"],
  ], { colW: [5.2, 7.13], fontSize: 13, rowH: 0.6 });
  callout(s, "노드 Role 에 애플리케이션 권한(S3, DynamoDB 등)을 주지 말 것. 노드 자격증명은 호스트 파일에 있어 hostPath·특권 Pod 이 읽을 수 있음 → 앱 권한은 Pod Identity / IRSA", { y: 5.9, h: 0.85, color: C.red });
}

{
  const s = base("Access Entry – IAM 주체를 클러스터에 연결");
  table(s, [
    ["인증 모드", "Access Entry", "aws-auth ConfigMap", "비고"],
    ["CONFIG_MAP", "❌", "✅", "레거시 – Hybrid Nodes 사용 불가"],
    ["API_AND_CONFIG_MAP", "✅", "✅", "마이그레이션 단계, Access Entry 우선"],
    ["API", "✅", "❌", "권장 최종 상태"],
  ], { colW: [3, 2, 2.5, 4.83], fontSize: 13, rowH: 0.5 });
  table(s, [
    ["타입", "대상", "자동 부여", "Access Policy"],
    ["STANDARD", "사람, CI/CD, 운영 도구", "없음 (직접 지정)", "✅"],
    ["EC2_LINUX / EC2_WINDOWS", "자체 관리형 EC2 노드", "system:nodes", "❌"],
    ["HYBRID_LINUX", "Hybrid Nodes Role", "system:nodes, username system:node:{{SessionName}}", "❌"],
  ], { y: 3.75, colW: [3, 3, 4.5, 1.83], fontSize: 13, rowH: 0.5 });
  callout(s, "인증 모드 변경은 CONFIG_MAP → API_AND_CONFIG_MAP → API 한 방향으로만 가능 · HYBRID_LINUX Access Entry 는 자동 생성되지 않으므로 직접 만들어야 함", { y: 6.05, h: 0.75 });
}

{
  const s = base("Access Entry – 권한 부여 방법");
  table(s, [
    ["방법", "설정 위치", "범위", "적합"],
    ["Access Policy (AWS 관리형)", "EKS API (associate-access-policy)", "클러스터 전체 또는 namespace", "표준 역할을 빠르게, IaC 로 관리"],
    ["kubernetesGroups + RBAC", "Access Entry 그룹 → RoleBinding", "자유롭게 세분화", "사용자 정의 권한"],
  ], { colW: [3, 3.6, 2.8, 2.93], fontSize: 13, rowH: 0.6 });
  table(s, [
    ["Access Policy", "대응 K8s 역할", "설명"],
    ["AmazonEKSClusterAdminPolicy", "cluster-admin", "모든 권한"],
    ["AmazonEKSAdminPolicy", "admin", "namespace 관리자 (RBAC 편집 포함)"],
    ["AmazonEKSEditPolicy", "edit", "대부분 리소스 수정, RBAC 제외"],
    ["AmazonEKSViewPolicy", "view", "조회 (Secret 제외)"],
  ], { y: 3.55, colW: [4.2, 2.8, 5.33], fontSize: 13, rowH: 0.48 });
  callout(s, "Access Policy 와 RBAC 는 합집합 – deny 가 없으므로 \"넓게 주고 RBAC 로 줄이기\"는 동작하지 않음. 클러스터 생성자 관리자 권한(bootstrap)은 프로덕션에서 끄고 명시적으로 부여", { y: 6.05, h: 0.75 });
}

{
  const s = base("EKS Pod Identity – 동작 원리");
  box(s, 0.6, 2.0, 2.4, 1.2, "Pod (SDK)\nServiceAccount", C.teal, { bold: true });
  box(s, 3.9, 2.0, 2.8, 1.2, "eks-pod-identity-agent\n(DaemonSet, hostNetwork)\n169.254.170.23:80", C.navy2, { fontSize: 11 });
  box(s, 7.6, 2.0, 2.4, 1.2, "EKS Auth API\neks-auth.<region>.api.aws", C.orange, { fontSize: 11 });
  box(s, 10.6, 2.0, 2.1, 1.2, "애플리케이션\nIAM Role", C.purple, { bold: true });
  arrow(s, 3.0, 2.6, 3.9, 2.6, "① SA 토큰", { dy: -0.05 });
  arrow(s, 6.7, 2.6, 7.6, 2.6, "② Assume...", { dy: -0.05 });
  arrow(s, 10.0, 2.6, 10.6, 2.6);
  s.addText("②는 노드 자격증명(Hybrid Role)으로 서명", { x: 5.6, y: 3.3, w: 4, h: 0.3, fontSize: 10, color: C.sub, align: "center" });
  bullets(s, [
    "Pod Identity Association: (클러스터, namespace, ServiceAccount) → IAM Role 매핑을 EKS API 로 관리",
    "Role 신뢰 정책 Principal = pods.eks.amazonaws.com → 클러스터와 무관하게 재사용 가능",
    "세션 태그 자동 부여 (kubernetes-namespace, kubernetes-service-account ...) → ABAC",
    "하이브리드 노드 주의사항",
    ["애드온 설정 daemonsets.hybrid.create: true 필요 (기본은 하이브리드 노드 제외)", 1],
    ["Hybrid Role 에 eks-auth:AssumeRoleForPodIdentity, 노드 → eks-auth 443", 1],
    ["Association 생성 전에 떠 있던 Pod 는 재시작해야 함", 1],
  ], { y: 3.8, h: 3.1, fontSize: 14 });
}

{
  const s = base("IRSA – 동작 원리");
  box(s, 0.6, 2.0, 2.6, 1.2, "kube-apiserver\n(OIDC Issuer)\n서명된 SA 토큰", C.navy2, { fontSize: 11 });
  box(s, 4.0, 2.0, 2.6, 1.2, "Pod (SDK)\nSA 어노테이션\neks.amazonaws.com/role-arn", C.teal, { fontSize: 11 });
  box(s, 7.4, 2.0, 2.6, 1.2, "AWS STS\nAssumeRoleWith\nWebIdentity", C.orange, { fontSize: 11 });
  box(s, 10.6, 2.0, 2.1, 1.2, "IAM OIDC\nProvider\n(JWKS 검증)", C.purple, { fontSize: 11 });
  arrow(s, 3.2, 2.6, 4.0, 2.6, "JWT 마운트", { dy: -0.05 });
  arrow(s, 6.6, 2.6, 7.4, 2.6, "JWT 제출", { dy: -0.05 });
  arrow(s, 10.0, 2.6, 10.6, 2.6, "", { both: true });
  bullets(s, [
    "클러스터마다 IAM OIDC Provider 1개 등록, Role 신뢰 정책에 OIDC Provider ARN + sub(namespace/SA) 조건",
    "Webhook(컨트롤 플레인)이 AWS_ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE 주입 → 노드 에이전트 불필요",
    "⚠️ sub 조건을 system:serviceaccount:* 처럼 넓게 쓰면 모든 SA 가 Role 을 가져갈 수 있음",
    "하이브리드 노드 주의사항",
    ["Pod → STS 리전 엔드포인트 443 (폐쇄망은 STS Interface Endpoint + DNS 포워딩)", 1],
    ["Hybrid Role 에 추가 권한 불필요, OIDC Discovery 는 STS 가 AWS 내부에서 조회", 1],
  ], { y: 3.8, h: 3.1, fontSize: 14 });
}

{
  const s = base("Pod Identity vs IRSA");
  table(s, [
    ["항목", "EKS Pod Identity", "IRSA"],
    ["신뢰 정책", "pods.eks.amazonaws.com – 클러스터 무관", "클러스터별 OIDC Provider + sub 조건"],
    ["여러 클러스터에서 Role 재사용", "쉬움 (Association 추가)", "클러스터마다 신뢰 정책 수정"],
    ["OIDC Provider", "불필요", "클러스터마다 1개 (계정 한도)"],
    ["매핑 위치", "EKS API (IAM 권한으로 통제)", "SA 어노테이션 (K8s 권한)"],
    ["세션 태그 / ABAC", "✅ 자동", "❌"],
    ["노드 에이전트", "필요 (하이브리드 활성화)", "불필요"],
    ["필요 엔드포인트", "노드 → eks-auth", "Pod → sts"],
    ["EKS 외 K8s", "❌", "✅"],
  ], { colW: [3.4, 4.6, 4.33], fontSize: 13, rowH: 0.52 });
  callout(s, "권장: 신규 워크로드는 Pod Identity. 하이브리드 노드에서 eks-auth 에 닿기 어렵거나 SDK/애드온이 미지원이면 IRSA. 한 SA 에는 한 방식만", { y: 6.0, h: 0.75 });
}

{
  const s = base("보안 통제 체크포인트");
  const cols = [
    ["자격증명 / 신원", ["SSM Activation 만료 짧게·등록 수 제한·사용 후 삭제", "Activation Code 는 비밀로 (Vault/Secrets Manager)", "Roles Anywhere 인증서 갱신 자동화, CRL", "Hybrid Role 클러스터별 분리", "CloudTrail: CreateActivation, CreateAccessEntry"]],
    ["네트워크", ["퍼블릭 엔드포인트는 publicAccessCidrs 제한", "10250 은 클러스터 ENI 서브넷에서만 허용", "NetworkPolicy 로 namespace 간 기본 차단", "DX 구간 암호화 (MACsec / VPN)"]],
    ["노드 / 워크로드", ["CIS 기반 OS 하드닝, SELinux/AppArmor", "SSH 최소화 → Session Manager", "Pod Security Admission (restricted/baseline)", "KMS Secrets 봉투 암호화", "앱 권한은 Pod Identity / IRSA"]],
  ];
  cols.forEach(([t, items], i) => {
    card(s, 0.5 + i * 4.18, 1.65, 3.97, 5.1, t, items, { color: [C.purple, C.teal, C.orange][i], fontSize: 13 });
  });
}

// =====================================================================
// 05 Cilium
// =====================================================================
section("05", "CNI 와 Cilium", "CNI 의 역할과 종류 → 하이브리드 노드의 AWS 지원 CNI Cilium");

{
  const s = base("CNI 란? – Pod 가 생성될 때 무슨 일이 일어나나", "CNCF 표준 규격. Kubernetes 는 Pod 네트워크를 CNI 플러그인에 위임 → CNI 가 없으면 노드는 NotReady");
  const st = [
    ["kube-scheduler", "Pod 를 노드에 배치", C.navy2],
    ["kubelet", "RunPodSandbox", C.navy2],
    ["containerd", "netns 생성\nCNI ADD 호출", C.navy2],
    ["CNI 플러그인", "/opt/cni/bin\n설정 /etc/cni/net.d", C.orange],
    ["IPAM", "Pod IP 할당\n10.85.0.23", C.teal],
    ["결과", "veth · IP · 라우트\n→ 앱 컨테이너 시작", C.green],
  ];
  st.forEach(([t, d, c], i) => {
    const x = 0.5 + i * 2.1;
    box(s, x, 1.7, 1.85, 0.75, t, c, { bold: true, fontSize: 12 });
    s.addText(d, { x, y: 2.5, w: 1.85, h: 0.8, fontSize: 11, color: C.sub, align: "center", valign: "top" });
    if (i < st.length - 1) arrow(s, x + 1.85, 2.07, x + 2.1, 2.07);
  });
  table(s, [
    ["Kubernetes 네트워크 모델 (CNI 가 지켜야 하는 약속)", "CNI 명령"],
    ["모든 Pod 는 고유한 IP 를 가진다", "ADD – Pod 에 네트워크 연결"],
    ["Pod ↔ Pod 는 NAT 없이 통신한다 (어느 노드에 있든)", "DEL – 해제, IP 반환"],
    ["노드 에이전트 ↔ 그 노드의 Pod 통신 가능", "CHECK / VERSION (1.1: GC, STATUS)"],
  ], { y: 3.55, colW: [7.5, 4.83], fontSize: 13, rowH: 0.55 });
  callout(s, "Service(ClusterIP) 처리는 원래 kube-proxy 의 역할 – Cilium 처럼 kube-proxy 를 대체(KPR)하는 CNI 도 있음", { y: 6.05 });
}

{
  const s = base("CNI 의 역할", "①~③ 은 스펙상 필수, ④ 이후는 대부분의 CNI 제품이 함께 제공하는 확장 기능");
  const roles = [
    ["①", "인터페이스 연결", "veth · ipvlan · macvlan · netkit", C.orange],
    ["②", "IPAM", "host-local · cluster-pool · VPC ENI IP", C.orange],
    ["③", "노드 간 라우팅", "오버레이 · 네이티브(BGP) · 클라우드(VPC)", C.orange],
    ["④", "NetworkPolicy", "iptables · eBPF · OVS flow", C.navy2],
    ["⑤", "Service LB", "kube-proxy 대체 (Cilium KPR, Calico eBPF)", C.navy2],
    ["⑥", "외부 연동", "BGP 광고 · LB IP 할당 · Egress Gateway", C.navy2],
    ["⑦", "암호화", "WireGuard · IPsec", C.navy2],
    ["⑧", "관측성", "Hubble · flow logs", C.navy2],
  ];
  roles.forEach(([n, t, d, c], i) => {
    const x = 0.5 + (i % 4) * 3.1, y = 1.65 + Math.floor(i / 4) * 1.95;
    card(s, x, y, 2.93, 1.75, t, d, { num: n,  color: c === C.orange ? C.orange : C.green, fontSize: 12, titleSize: 15 });
  });
  table(s, [
    ["플러그인 분류", "Main (인터페이스)", "IPAM", "Meta / Chained", "멀티 네트워크"],
    ["예", "bridge, ptp, macvlan, ipvlan, host-device", "host-local, dhcp, static", "portmap, bandwidth, tuning, firewall", "Multus"],
  ], { y: 5.75, colW: [1.9, 3.5, 2.2, 3.0, 1.73], fontSize: 11, rowH: 0.45 });
}

{
  const s = base("노드 간 라우팅 방식 3가지");
  table(s, [
    ["방식", "동작", "장점", "단점", "대표"],
    ["오버레이\n(VXLAN / Geneve / IPIP)", "Pod 패킷을 노드 IP 로 캡슐화", "네트워크 장비 변경 불필요", "캡슐화 오버헤드, MTU 감소,\nPod IP 가 밖에서 안 보임", "Flannel, Cilium(기본),\nCalico VXLAN"],
    ["네이티브 라우팅\n(BGP / 정적)", "라우터가 PodCIDR → 노드 경로 보유", "성능, Pod IP 그대로 보임", "라우터 BGP / 정적 라우트 협의", "Calico BGP,\nCilium native"],
    ["클라우드 네이티브", "Pod IP = VPC IP, VPC 가 직접 라우팅", "오버레이 없음,\nSG·VPC 기능과 통합", "해당 클라우드 전용,\nIP 소모 큼", "Amazon VPC CNI,\nAzure CNI"],
  ], { colW: [2.4, 2.9, 2.4, 2.8, 1.83], fontSize: 12, rowH: 1.05 });
  callout(s, "Hybrid Nodes: 온프레미스에는 VPC 가 없으므로 ③ 은 불가 → 오버레이 또는 네이티브 라우팅 중 선택 (README 의 3가지 Pod 네트워크 방식)", { y: 5.6, h: 0.8 });
}

{
  const s = base("주요 CNI 비교");
  table(s, [
    ["CNI", "데이터패스", "라우팅", "Policy", "특징", "Hybrid Nodes"],
    ["Amazon VPC CNI", "Linux 라우팅", "VPC 네이티브 (ENI IP)", "✅", "Pod IP = VPC IP, SG for Pods", "❌ 미지원"],
    ["Cilium", "eBPF", "VXLAN, native, BGP", "✅ L7", "KPR, Hubble, LB IPAM, Gateway API", "✅ AWS 지원"],
    ["Calico", "iptables / eBPF / VPP", "BGP(BIRD), VXLAN, IPIP", "✅", "BGP 생태계, 정책 전용 모드", "동작 (지원 대상 아님)"],
    ["Flannel", "Linux 라우팅", "VXLAN, host-gw", "❌", "가장 단순 (k3s 기본)", "비권장"],
    ["Antrea", "OVS", "Geneve, VXLAN", "✅", "VMware 생태계, Windows", "지원 대상 아님"],
    ["OVN-Kubernetes", "OVS / OVN", "Geneve", "✅", "OpenShift 기본", "지원 대상 아님"],
    ["Weave Net", "커널 / 사용자 공간", "메시 오버레이", "✅", "개발 중단 – 신규 사용 비권장", "❌"],
    ["Multus (메타)", "다른 CNI 위임", "-", "-", "Pod 에 인터페이스 여러 개 (SR-IOV, RDMA)", "자체 검증"],
  ], { colW: [2.0, 2.0, 2.4, 0.9, 3.4, 1.63], fontSize: 12, rowH: 0.56 });
}

{
  const s = base("Hybrid Nodes 에서의 CNI 구성", "한 클러스터 안에 CNI 두 개가 공존");
  group(s, 0.6, 1.6, 5.4, 2.6, "클라우드 노드 (EC2)", C.orange);
  box(s, 0.9, 2.15, 4.8, 1.8, "Amazon VPC CNI\n(aws-node DaemonSet)\n\nPod IP = VPC IP", C.orange, { fontSize: 14 });
  group(s, 7.33, 1.6, 5.4, 2.6, "하이브리드 노드 (온프레미스)", C.teal);
  box(s, 7.63, 2.15, 4.8, 1.8, "Cilium\n(nodeAffinity: compute-type=hybrid)\n\nPod IP = remotePodNetworks", C.teal, { fontSize: 14 });
  arrow(s, 6.0, 3.05, 7.33, 3.05, "VPN / DX + 라우팅", { both: true, width: 2 });
  bullets(s, [
    "VPC CNI 애드온 DaemonSet 은 하이브리드 노드를 자동 제외, Cilium 은 nodeAffinity 로 하이브리드 노드에만",
    "Cilium IP 풀 = remotePodNetworks – 다르면 라우팅·웹훅·ALB 가 깨짐",
    "클라우드 Pod 는 Cilium Identity 가 없음 → Cilium 정책에서는 CIDR 로 지정",
    "GPU RDMA / 고속 스토리지 네트워크: Cilium(기본) + Multus/SR-IOV(보조) – AWS 지원 범위 밖, 자체 검증",
  ], { y: 4.5, h: 2.4, fontSize: 14 });
}

{
  const s = base("왜 Cilium 인가 – eBPF");
  table(s, [
    ["관점", "iptables 기반 (kube-proxy 등)", "eBPF 기반 (Cilium)"],
    ["Service 조회", "규칙 체인 순차 확인 → O(n)", "BPF 해시 맵 → O(1)"],
    ["규칙 갱신", "테이블 재작성, 대규모에서 느림", "맵 엔트리 단위 갱신"],
    ["정책 식별 기준", "IP 주소", "Identity (라벨 기반 숫자 ID)"],
    ["관측성", "conntrack, tcpdump", "Hubble 흐름 단위 관측"],
    ["L7 정책", "불가", "Envoy 연동 HTTP / gRPC / DNS"],
  ], { colW: [2.6, 4.9, 4.83], fontSize: 13, rowH: 0.58 });
  bullets(s, [
    "VPC CNI 는 하이브리드 노드에서 동작하지 않음 → AWS 빌드 Cilium 차트(oci://public.ecr.aws/eks/cilium/cilium)",
    "AWS 지원 범위: VXLAN, Cluster Scope IPAM, NetworkPolicy, BGP Control Plane, Ingress/Gateway, LB IPAM, KPR(IPv4)",
    "클라우드 노드와 공존 시 nodeAffinity 로 Cilium 은 하이브리드 노드에만",
  ], { y: 5.15, h: 1.8, fontSize: 13 });
}

{
  const s = base("Cilium 컴포넌트와 IPAM");
  table(s, [
    ["컴포넌트", "역할", "배치"],
    ["cilium-agent (DS)", "eBPF 로드, Pod 네트워크, 정책, BGP 스피커", "하이브리드 노드에만"],
    ["cilium-operator", "IPAM 블록 할당, 가비지 컬렉션", "하이브리드 또는 클라우드 노드"],
    ["cilium-envoy", "L7 정책, Ingress / Gateway API", "필요 시"],
    ["Hubble / Relay / UI", "흐름 관측", "선택"],
  ], { colW: [3, 5.8, 3.53], fontSize: 13, rowH: 0.55 });
  table(s, [
    ["IPAM 설정", "의미", "설계 팁"],
    ["ipam.mode: cluster-pool", "Operator 가 노드별 PodCIDR 블록 할당", "AWS 지원 모드"],
    ["clusterPoolIPv4PodCIDRList", "전체 Pod 풀", "remotePodNetworks 와 정확히 일치"],
    ["clusterPoolIPv4MaskSize", "노드당 블록 크기", "/25 = 128 IP, maxPods 보다 넉넉히"],
  ], { y: 4.45, colW: [3.6, 4.6, 4.13], fontSize: 13, rowH: 0.52 });
}

{
  const s = base("라우팅 모드 – README 3가지 방식과 Cilium 설정");
  table(s, [
    ["방식", "Cilium 핵심 설정", "노드 간 패킷"],
    ["Direct Routing", "routingMode: native + ipv4NativeRoutingCIDR + BGP", "원본 Pod IP 그대로"],
    ["Overlay (VXLAN)", "routingMode: tunnel, tunnelProtocol: vxlan (기본값)", "노드 IP 로 캡슐화, UDP 8472"],
    ["Node-level Masquerade", "enableIPv4Masquerade: true (+ bpf.masquerade)", "클러스터 밖으로 나갈 때 노드 IP 로 SNAT"],
  ], { colW: [2.8, 5.8, 3.73], fontSize: 13, rowH: 0.6 });
  table(s, [
    ["비교", "Tunnel (VXLAN)", "Native Routing"],
    ["네트워크팀 협의", "UDP 8472 만", "Pod CIDR 라우팅 (BGP / 정적)"],
    ["MTU", "노드 MTU − 50", "노드 MTU 그대로"],
    ["CPU", "캡슐화 / 디캡슐화 비용", "없음"],
    ["방화벽 / 로그", "노드 IP 만 보임", "Pod IP 그대로"],
  ], { y: 4.15, colW: [3, 4.6, 4.73], fontSize: 13, rowH: 0.5 });
}

{
  const s = base("BGP Control Plane – 운영 필수 설정");
  box(s, 0.6, 1.6, 3.8, 1.3, "CiliumBGPClusterConfig\n어떤 노드가, 어떤 ASN 으로,\n어느 피어와", C.navy2, { fontSize: 12 });
  box(s, 4.8, 1.6, 3.8, 1.3, "CiliumBGPPeerConfig\n타이머, Graceful Restart,\nAFI/SAFI", C.teal, { fontSize: 12 });
  box(s, 9.0, 1.6, 3.7, 1.3, "CiliumBGPAdvertisement\nPodCIDR / Service VIP", C.orange, { fontSize: 12 });
  arrow(s, 4.4, 2.25, 4.8, 2.25);
  arrow(s, 8.6, 2.25, 9.0, 2.25);
  table(s, [
    ["항목", "이유"],
    ["Graceful Restart", "Cilium 업그레이드로 agent 재시작 시 BGP 세션이 끊겨도 라우터가 경로를 유지"],
    ["타이머 / BFD", "기본 hold time 90초는 노드 장애 감지에 너무 김 → 9초/3초 + 라우터 BFD"],
    ["라우터 prefix 필터", "remotePodNetworks / LB 풀 대역만 허용 (0.0.0.0/0 광고 방지)"],
    ["ECMP (maximum-paths)", "같은 VIP 를 여러 노드가 광고할 때 분산"],
  ], { y: 3.3, colW: [3, 9.33], fontSize: 13, rowH: 0.6 });
  s.addText("확인: cilium bgp peers · cilium bgp routes advertised ipv4 unicast", { x: 0.6, y: 6.4, w: 12, h: 0.4, fontFace: MONO, fontSize: 12, color: C.sub });
}

{
  const s = base("Cilium 성능 – 구성별 상대 비교", "수치는 하드웨어·커널·NIC 에 따라 크게 달라짐 → 직접 측정 권장");
  table(s, [
    ["구성", "처리량", "지연", "CPU 효율", "요구사항", "적합"],
    ["① VXLAN + kube-proxy (워크샵 기본)", "★★☆", "★★☆", "★★☆", "없음", "PoC, 일반 웹"],
    ["② Native + kube-proxy", "★★★", "★★☆", "★★☆", "Pod CIDR 라우팅(BGP)", "성능 우선 (AWS 지원 범위 밖)"],
    ["③ Native + KPR + eBPF Host Routing", "★★★★", "★★★★", "★★★★", "② + KPR + bpf.masquerade + 커널 5.10+", "고성능 / 대규모"],
    ["④ ③ + netkit + BIG TCP", "★★★★★", "★★★★★", "★★★★★", "③ + 커널 6.x + NIC 지원", "GPU / AI 파이프라인"],
  ], { colW: [3.6, 1.1, 1.1, 1.2, 3.4, 1.93], fontSize: 12, rowH: 0.62 });
  table(s, [
    ["노드 MTU", "VXLAN Pod MTU", "페이로드 손실"],
    ["1500", "1450", "약 3.3%"],
    ["9000 (점보)", "8950", "약 0.6%"],
  ], { y: 4.95, w: 6, colW: [2, 2, 2], fontSize: 12, rowH: 0.4 });
  s.addText("하이브리드 ↔ 클라우드 트래픽은 대부분 VPN/DX 회선이 병목.\nCNI 튜닝 효과는 온프레미스 노드 간 트래픽(GPU 노드 간 데이터 이동)에서 주로 나타남.\n\n출처: Cilium Docs – CNI Performance Benchmark / Tuning Guide", { x: 6.9, y: 4.95, w: 5.9, h: 1.8, fontSize: 12, color: C.text, valign: "top" });
}

{
  const s = base("Cilium 성능 튜닝 체크리스트", "한 번에 하나씩 바꾸고 iperf3 / netperf 로 재측정");
  table(s, [
    ["순서", "항목", "설정", "효과"],
    ["1", "라우팅 모드", "routingMode: native + BGP (AWS 지원 범위 밖)", "캡슐화 제거, MTU 회복"],
    ["2", "kube-proxy 대체", "kubeProxyReplacement: \"true\"", "소켓 LB, 서비스 조회 O(1)"],
    ["3", "eBPF Host Routing", "bpf.masquerade: true (KPR 필요)", "iptables 우회"],
    ["4", "Bandwidth Manager", "bandwidthManager.enabled / bbr", "EDT 기반 egress 제한, BBR 혼잡 제어"],
    ["5", "MTU", "노드 점보 프레임 + 회선 MSS clamping", "노드 간 처리량"],
    ["6", "BIG TCP", "enableIPv4BIGTCP: true", "100G NIC 처리량"],
    ["7", "netkit", "bpf.datapathMode: netkit", "veth 오버헤드 제거"],
  ], { colW: [0.9, 2.6, 4.6, 4.23], fontSize: 13, rowH: 0.55 });
  callout(s, "4~7번은 AWS 지원 범위와 커널 요구사항 확인 필수 · KPR 을 켜면 kube-proxy 애드온이 하이브리드 노드에 뜨지 않도록 조정하고 k8sServiceHost 지정", { y: 6.05, h: 0.75 });
}

// =====================================================================
// 06 노드 수명주기
// =====================================================================
section("06", "노드 수명주기", "nodeadm 으로 설치 · 조인 · 업그레이드 · 제거");

{
  const s = base("nodeadm 명령");
  table(s, [
    ["명령", "설명"],
    ["nodeadm install <k8s-version> --credential-provider <ssm|iam-ra>", "containerd, kubelet, kubectl, aws-iam-authenticator, ecr-credential-provider, SSM agent / signing helper 설치"],
    ["nodeadm init -c file://nodeConfig.yaml", "자격증명 구성 → 클러스터 정보 조회 → kubelet 구성·시작 → 조인"],
    ["nodeadm upgrade <k8s-version> -c ...", "노드 구성요소를 새 K8s 버전으로 교체"],
    ["nodeadm uninstall", "구성요소 제거 + (SSM) 관리형 인스턴스 등록 해제"],
    ["nodeadm debug -c ...", "네트워크·자격증명·엔드포인트 연결성 진단"],
    ["nodeadm config check -c ...", "NodeConfig 검증"],
  ], { colW: [5.6, 6.73], fontSize: 12, rowH: 0.62 });
  callout(s, "폐쇄망: 아티팩트를 사내 저장소에 미러링하거나, Packer 로 미리 설치한 골든 이미지 사용", { y: 6.1 });
}

{
  const s = base("NodeConfig 예시");
  const code = (x, title, text) => {
    s.addText(title, { x, y: 1.5, w: 6, h: 0.4, fontSize: 14, bold: true, color: C.navy });
    s.addText(text, { x, y: 1.95, w: 6, h: 4.8, fontFace: MONO, fontSize: 11, color: "E6EDF3", fill: { color: "1E2530" }, valign: "top", margin: 10 });
  };
  code(0.5, "SSM", "apiVersion: node.eks.aws/v1alpha1\nkind: NodeConfig\nspec:\n  cluster:\n    name: my-cluster\n    region: ap-northeast-2\n  hybrid:\n    ssm:\n      activationCode: <CODE>\n      activationId: <ID>\n  kubelet:\n    flags:\n      - --node-labels=topology.kubernetes.io/zone=site-a\n      - --register-with-taints=dedicated=gpu:NoSchedule");
  code(6.83, "IAM Roles Anywhere", "apiVersion: node.eks.aws/v1alpha1\nkind: NodeConfig\nspec:\n  cluster:\n    name: my-cluster\n    region: ap-northeast-2\n  hybrid:\n    iamRolesAnywhere:\n      nodeName: factory-a-node-01  # = 인증서 CN\n      trustAnchorArn: arn:aws:rolesanywhere:...\n      profileArn: arn:aws:rolesanywhere:...\n      roleArn: arn:aws:iam::...:role/Hybrid...\n      certificatePath: /etc/iam/pki/server.pem\n      privateKeyPath: /etc/iam/pki/server.key");
}

{
  const s = base("수명주기와 업그레이드 전략");
  const st = ["Provisioned\n(OS 설치)", "Installed\nnodeadm install", "Joined\nnodeadm init", "Ready\nCNI 동작", "Cordoned\ndrain", "Upgraded\nnodeadm upgrade"];
  st.forEach((t, i) => {
    const x = 0.5 + i * 2.1;
    box(s, x, 1.6, 1.85, 1.0, t, i === 3 ? C.green : C.navy2, { fontSize: 11 });
    if (i < st.length - 1) arrow(s, x + 1.85, 2.1, x + 2.1, 2.1);
  });
  s.addText("Upgraded → uncordon → Ready   /   Cordoned → nodeadm uninstall + kubectl delete node → Removed", { x: 0.5, y: 2.75, w: 12.3, h: 0.4, fontSize: 12, color: C.sub, align: "center" });
  table(s, [
    ["전략", "방법", "장단점"],
    ["인플레이스", "drain → nodeadm upgrade → uncordon", "추가 하드웨어 불필요 / 롤백 번거로움"],
    ["교체 (Blue/Green)", "새 노드 조인 → 기존 노드 drain → uninstall", "안전·롤백 쉬움 / 여유 용량 필요"],
  ], { y: 3.4, colW: [2.6, 5.2, 4.53], fontSize: 13, rowH: 0.6 });
  bullets(s, [
    "순서: 컨트롤 플레인 먼저 → 노드 나중 (kubelet 은 컨트롤 플레인보다 새 버전일 수 없음)",
    "OS 패치·커널 업데이트도 drain → 작업 → uncordon, PodDisruptionBudget 사전 설정",
    "SSM 재조인 시 새 활성화(또는 남은 등록 수)가 필요하고 새 mi- ID 를 받음",
  ], { y: 5.4, h: 1.5, fontSize: 13 });
}

// =====================================================================
// 07 운영
// =====================================================================
section("07", "운영", "애드온 · 관측성 · 스토리지 · 회선 단절 · 트러블슈팅");

{
  const s = base("애드온 / 주요 컴포넌트 호환성");
  table(s, [
    ["컴포넌트", "하이브리드", "비고", "컴포넌트", "하이브리드", "비고"],
    ["kube-proxy", "✅", "EKS 애드온 그대로", "AWS LB Controller", "✅", "클라우드 노드 권장"],
    ["CoreDNS", "✅", "양쪽 배치 권장", "cert-manager 등", "✅", "웹훅 라우팅 확인"],
    ["VPC CNI", "❌", "Cilium 사용", "EBS / EFS CSI", "❌", "온프레미스 CSI (FSx CSI 는 ✅)"],
    ["Pod Identity Agent", "✅", "하이브리드 DS + 자격증명 파일", "Karpenter / CA", "❌", "자동 프로비저닝 없음"],
    ["CloudWatch Observability", "✅", "RUN_WITH_IRSA 필요", "GPU", "✅", "드라이버 + GPU Operator"],
    ["ADOT / Node Monitoring", "✅", "", "metrics-server", "✅", "APIService 라우팅 확인"],
  ], { colW: [2.4, 1.1, 2.6, 2.4, 1.2, 2.63], fontSize: 12, rowH: 0.55 });
  bullets(s, [
    "관측성: 컨트롤 플레인 로그(authenticator 포함) 활성화, CloudWatch / AMP / AMG 또는 기존 사내 모니터링",
    "스토리지: 벤더 CSI(Trident, Portworx, Dell CSM, vSphere), local-path, Rook-Ceph, Longhorn, NFS CSI",
  ], { y: 5.6, h: 1.3, fontSize: 13 });
}

{
  const s = base("리전 연결이 끊기면?");
  table(s, [
    ["항목", "단절 중 동작"],
    ["실행 중 Pod", "계속 실행 (kubelet 이 로컬 상태 유지)"],
    ["새 Pod 스케줄링 / 스케일링", "불가 (API 서버 접근 불가)"],
    ["노드 상태", "일정 시간 후 NotReady / Unknown"],
    ["Pod 축출", "Unknown 지속 시 재스케줄 시도 (unreachable taint, 기본 300초 toleration)"],
    ["Service 엔드포인트", "해당 노드 Pod 가 엔드포인트에서 빠질 수 있음"],
    ["재연결 후", "kubelet 상태 재동기화, 자격증명 자동 갱신"],
  ], { colW: [3.6, 8.73], fontSize: 13, rowH: 0.55 });
  bullets(s, [
    "단절에 민감한 워크로드는 tolerationSeconds 를 늘려 불필요한 축출 방지",
    "사이트 내 트래픽은 사이트 내에서 처리 (trafficDistribution: PreferClose)",
    "imagePullPolicy: IfNotPresent + 사내 레지스트리 미러, 회선 이중화(DX + VPN) + Game Day",
  ], { y: 5.4, h: 1.5, fontSize: 13 });
}

{
  const s = base("트러블슈팅");
  table(s, [
    ["증상", "확인 사항"],
    ["nodeadm init 실패 (자격증명)", "SSM 활성화 만료/등록 수 초과, Role 신뢰 정책, NTP 시계 동기화"],
    ["AccessDenied: DescribeCluster / ListAccessEntries", "Hybrid Role 권한 (두 액션 모두), 리소스 ARN, IAM 전파 ~1분"],
    ["노드가 kubectl get nodes 에 안 보임", "HYBRID_LINUX Access Entry, 노드 → API 443, journalctl -u kubelet"],
    ["노드 NotReady", "CNI 미설치(정상 단계), Cilium Pod 상태, IPAM 풀 불일치/소진"],
    ["kubectl logs/exec 타임아웃", "컨트롤 플레인 → 노드 10250, VPC 라우트에 Remote Node CIDR"],
    ["failed calling webhook", "Pod CIDR 라우팅, 웹훅을 클라우드 노드로 이동"],
    ["큰 응답만 멈춤", "MTU / PMTUD 차단 → MSS clamping"],
    ["ALB 타깃 unhealthy", "Pod CIDR → TGW 라우트, 온프레미스 방화벽, LB 보안그룹"],
  ], { colW: [4.6, 7.73], fontSize: 12, rowH: 0.56 });
  s.addText("sudo nodeadm debug -c file://nodeConfig.yaml   ·   kubectl -n kube-system exec ds/cilium -- cilium status --verbose", { x: 0.5, y: 6.55, w: 12.3, h: 0.35, fontFace: MONO, fontSize: 11, color: C.sub });
}

// =====================================================================
// 08 도입 가이드
// =====================================================================
section("08", "도입 가이드", "추천 아키텍처 · 체크리스트 · 흔한 실수 · 워크샵");

{
  const s = base("추천 연결 아키텍처");
  const arch = [
    ["A", "PoC / 소규모", "Site-to-Site VPN + TGW\n터널 2개 모두 구성, BGP\n가능하면 CGW 2대(다른 ISP)", C.navy2],
    ["B ★", "프로덕션 DC", "DX 2개 로케이션 + DXGW + Transit VIF → TGW\n백업 VPN (BGP 로 DX 우선)\nPrivate 엔드포인트 + Route 53 Resolver", C.orange],
    ["C", "규제 환경", "DX + 암호화\nMACsec 또는 DX 위 IPsec VPN", C.purple],
    ["D", "다수 엣지 사이트", "사이트별 VPN / SD-WAN → TGW (Connect)\n사이트별 CIDR·레이블\n토폴로지 기반 트래픽", C.teal],
  ];
  arch.forEach(([n, t, d, c], i) => {
    const x = 0.5 + (i % 2) * 6.27, y = 1.65 + Math.floor(i / 2) * 2.6;
    s.addShape(pptx.ShapeType.roundRect, { x, y, w: 6.06, h: 2.35, rectRadius: 0.12, fill: { color: C.white }, line: { color: C.line, width: 0.75 }, shadow: shadow() });
    s.addShape(pptx.ShapeType.ellipse, { x: x + 0.3, y: y + 0.35, w: 1.0, h: 1.0, fill: { color: c }, line: { color: c } });
    s.addText(n, { x: x + 0.3, y: y + 0.35, w: 1.0, h: 1.0, fontSize: 20, bold: true, color: C.white, align: "center", valign: "middle", margin: 0 });
    s.addText(t, { x: x + 1.55, y: y + 0.3, w: 4.3, h: 0.5, fontSize: 18, bold: true, color: C.navy, margin: 0 });
    s.addText(d, { x: x + 1.55, y: y + 0.85, w: 4.3, h: 1.35, fontSize: 13, color: C.text, valign: "top", margin: 0 });
  });
}

{
  const s = base("온프레미스 설치 체크리스트 (요약)");
  const cols = [
    ["네트워크", ["IP 계획: 4개 CIDR 중첩 없음, IPAM 등록", "회선 이중화 (DX/VPN), BGP", "라우팅 3곳 (VPC · TGW · 사내 라우터)", "포트 매트릭스 (443 / 10250 / 8472 / 179)", "DNS 조건부 포워딩", "MTU · MSS clamping", "프록시: HTTPS_PROXY / NO_PROXY"]],
    ["보안", ["SSM 또는 Roles Anywhere 결정", "Hybrid Role 최소 권한", "HYBRID_LINUX Access Entry", "엔드포인트 노출 범위", "NetworkPolicy 기본 차단", "CloudTrail / 컨트롤 플레인 로그"]],
    ["서버", ["지원 OS · 커널 버전", "NTP 시계 동기화", "swap off, 커널 모듈 / sysctl", "복제 VM 의 machine-id / hostname 중복 제거", "골든 이미지 + 자동화 (Packer / Ansible)", "레이블 / 테인트 표준"]],
  ];
  cols.forEach(([t, items], i) => {
    card(s, 0.5 + i * 4.18, 1.65, 3.97, 5.1, t, items, { color: [C.teal, C.purple, C.orange][i], fontSize: 13 });
  });
}

{
  const s = base("흔한 실수 TOP 10");
  const top = [
    "CIDR 중첩 (Docker 기본 대역, 다른 VPC, 사무망)",
    "VPC 라우트 테이블에 Remote CIDR 누락 → logs/exec 타임아웃",
    "10250 인바운드 미개방 → Ready 인데 logs/exec 안 됨",
    "Pod CIDR 비라우팅 상태로 웹훅을 하이브리드에 배치",
    "MTU / PMTUD – ICMP 차단으로 큰 패킷만 블랙홀",
    "시계 오차 → SignatureDoesNotMatch, 인증 실패",
    "방화벽 SSL Inspection 으로 AWS 엔드포인트 TLS 실패",
    "복제 VM 의 machine-id / hostname 중복",
    "NO_PROXY 누락 → 클러스터 내부 통신이 프록시로",
    "SSM Activation 만료 / 등록 수 초과 → 신규 조인 실패",
  ];
  top.forEach((t, i) => {
    const x = 0.6 + Math.floor(i / 5) * 6.2, y = 1.55 + (i % 5) * 1.05;
    s.addShape(pptx.ShapeType.ellipse, { x, y: y + 0.12, w: 0.65, h: 0.65, fill: { color: i < 5 ? C.red : C.orange }, line: { color: C.white } });
    s.addText(String(i + 1), { x, y: y + 0.12, w: 0.65, h: 0.65, fontSize: 16, bold: true, color: C.white, align: "center", valign: "middle" });
    s.addText(t, { x: x + 0.8, y, w: 5.2, h: 0.9, fontSize: 14, color: C.text, valign: "middle" });
  });
}

{
  const s = base("Best Practices");
  const bp = [
    ["혼합 모드로 시작", "시스템 컴포넌트는 클라우드 노드, 업무 워크로드는 하이브리드 노드"],
    ["Pod CIDR 라우팅", "BGP 로 라우팅 가능하게 설계 – 장기적으로 제약이 가장 적음"],
    ["넉넉한 CIDR", "노드 수 × 블록 크기로 산정, 사내 IPAM 에 등록"],
    ["골든 이미지 + 자동화", "Packer / Ansible / Terraform 으로 노드 조인을 반복 가능하게"],
    ["레이블 / 테인트", "사이트·하드웨어 구분 (topology.kubernetes.io/zone, GPU taint)"],
    ["PDB + drain", "패치·업그레이드는 drain → 작업 → uncordon"],
    ["회선 이중화", "DX + VPN, 단절 시나리오 테스트 (Game Day)"],
    ["권한 분리", "앱 권한은 Pod Identity / IRSA, 노드 Role 은 최소 권한"],
    ["관측성", "컨트롤 플레인 로그 + 노드/Pod 메트릭 + 회선 메트릭"],
  ];
  bp.forEach(([t, d], i) => {
    const x = 0.5 + (i % 3) * 4.18, y = 1.6 + Math.floor(i / 3) * 1.75;
    s.addShape(pptx.ShapeType.roundRect, { x, y, w: 3.97, h: 1.55, rectRadius: 0.12, fill: { color: C.white }, line: { color: C.line, width: 0.75 }, shadow: shadow() });
    s.addShape(pptx.ShapeType.ellipse, { x: x + 0.25, y: y + 0.3, w: 0.55, h: 0.55, fill: { color: cur.accent }, line: { color: cur.accent } });
    s.addText(String(i + 1), { x: x + 0.25, y: y + 0.3, w: 0.55, h: 0.55, fontSize: 15, bold: true, color: C.white, align: "center", valign: "middle", margin: 0 });
    s.addText(t, { x: x + 1.0, y: y + 0.22, w: 2.8, h: 0.45, fontSize: 15, bold: true, color: C.navy, valign: "middle", margin: 0 });
    s.addText(d, { x: x + 1.0, y: y + 0.68, w: 2.8, h: 0.75, fontSize: 12, color: C.text, valign: "top", margin: 0 });
  });
}

{
  const s = base("워크샵 – AWS 계정 하나로 전체 과정 실습", "별도 VPC 를 가상 온프레미스로, Transit Gateway 를 VPN/DX 대용으로 사용");
  group(s, 0.5, 1.5, 4.6, 3.4, "EKS VPC 10.0.0.0/16", C.orange);
  box(s, 0.8, 2.0, 4.0, 0.7, "EKS 컨트롤 플레인 (Public)", C.orange);
  box(s, 0.8, 2.85, 4.0, 0.7, "클라우드 노드 x2 (VPC CNI)", C.gray);
  box(s, 0.8, 3.7, 4.0, 0.7, "ALB", C.gray);
  box(s, 5.6, 2.6, 2.1, 1.0, "Transit\nGateway", C.purple, { bold: true });
  group(s, 8.2, 1.5, 4.6, 3.4, "가상 온프레미스 VPC 10.80.0.0/16", C.teal);
  box(s, 8.5, 2.0, 4.0, 0.7, "onprem-node-1 (Ubuntu, Cilium)", C.teal);
  box(s, 8.5, 2.85, 4.0, 0.7, "onprem-node-2 (Ubuntu, Cilium)", C.teal);
  box(s, 8.5, 3.7, 4.0, 0.7, "EC2 Instance Connect Endpoint", C.gray);
  arrow(s, 5.1, 3.1, 5.6, 3.1, "", { both: true });
  arrow(s, 7.7, 3.1, 8.2, 3.1, "", { both: true });
  table(s, [
    ["Lab", "00 사전 준비", "01 Terraform 배포", "02 자격증명", "03 노드 조인", "04 Cilium", "05 워크로드", "06 ALB", "07 Day-2", "08 정리"],
  ], { y: 5.25, fontSize: 11, colW: [0.8, 1.25, 1.9, 1.25, 1.25, 1.15, 1.25, 1.05, 1.2, 1.23] });
  s.addText("※ 워크샵은 EC2 를 하이브리드 노드로 쓰는 학습용 구성이며, 프로덕션 지원 구성이 아닙니다.", { x: 0.5, y: 6.2, w: 12.3, h: 0.4, fontSize: 12, color: C.sub });
}

// 마무리
pptx.addSection({ title: "마무리" });
curSection = "마무리";
{
  const s = newSlide("Closing");
  s.addShape(pptx.ShapeType.ellipse, { x: 10.3, y: -2.2, w: 5, h: 5, fill: { color: C.orange, transparency: 88 }, line: { color: C.orange, transparency: 100 } });
  s.addShape(pptx.ShapeType.ellipse, { x: 11.6, y: 5.6, w: 3, h: 3, fill: { color: C.white, transparency: 100 }, line: { color: C.teal, width: 1.5, transparency: 40 } });
  s.addText("Thank you", { placeholder: "title" });
  s.addText("참고 자료", { x: 0.9, y: 2.75, w: 8, h: 0.5, fontSize: 20, bold: true, color: C.orange, margin: 0 });
  const refs = [
    ["EKS Hybrid Nodes 공식 문서", "docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-overview.html"],
    ["Configure CNI for hybrid nodes", "docs.aws.amazon.com/eks/latest/userguide/hybrid-nodes-cni.html"],
    ["Cilium 문서 / 성능 벤치마크", "docs.cilium.io"],
    ["AWS Blog", "Use your on-premises infrastructure in Amazon EKS clusters with Amazon EKS Hybrid Nodes"],
    ["이 저장소", "docs/ (01~13장) · workshop/ (Lab 00~08)"],
  ];
  refs.forEach(([t, d], i) => {
    const y = 3.4 + i * 0.62;
    s.addText(t, { x: 0.9, y, w: 3.4, h: 0.5, fontSize: 14, bold: true, color: C.white, valign: "middle", margin: 0 });
    s.addText(d, { x: 4.3, y, w: 8.5, h: 0.5, fontSize: 14, color: C.muted, valign: "middle", margin: 0 });
  });
}

// pptxgenjs 는 테마의 동아시아(ea) 글꼴을 비워 두므로 한글이 대체 글꼴(명조 등)로 보인다 → 테마에 직접 기록
async function setEastAsianFont(file, font) {
  const fs = require("fs");
  const JSZip = require(require.resolve("jszip", { paths: [require.resolve("pptxgenjs")] }));
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const p = "ppt/theme/theme1.xml";
  const xml = (await zip.file(p).async("string")).replace(/<a:ea typeface=""\s*\/>/g, `<a:ea typeface="${font}"/>`);
  zip.file(p, xml);
  // 파일 항목만 새 ZIP 으로 옮긴다 (폴더 항목이 있으면 일부 클라우드 서비스에서 열리지 않음)
  const out = new JSZip();
  for (const [n, f] of Object.entries(zip.files)) if (!f.dir) out.file(n, await f.async("nodebuffer"), { createFolders: false });
  fs.writeFileSync(file, await out.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

(async () => {
  await pptx.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  await setEastAsianFont(OUT, FONT);
  console.log("written:", OUT, "slides:", pageNo);
})().catch((e) => { console.error(e); process.exit(1); });
