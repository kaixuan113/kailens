import { ChevronRight, Eye, GripVertical, Star, Trash2 } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Link } from "react-router-dom";
import { photoUrls, thumbUrl, type Work } from "../lib/api";

const LONG_PRESS_MS = 320;
const CANCEL_MOVE_PX = 10;
const FLIP_MS = 220;
const SCROLL_EDGE = 96;
const CARD_THUMB_WIDTH = 900;

type Props = {
  works: Work[];
  enabled: boolean;
  onReorder: (next: Work[]) => void;
  onEdit: (work: Work) => void;
  onDelete: (work: Work) => void;
};

/** 网格里每个位置（slot）的文档坐标。拖动开始时量一次，之后纯计算。 */
type Slot = { left: number; top: number; width: number; height: number };

type DragState = {
  id: number;
  pointerId: number;
  /** 按下点相对卡片左上角的偏移，用文档坐标算位移 */
  offsetX: number;
  offsetY: number;
  /** 最近一次指针位置（client 坐标），每帧读这里 */
  clientX: number;
  clientY: number;
  slots: Slot[];
  /** 卡片 id -> 它原本所在的 slot 序号 */
  home: Map<number, number>;
  changed: boolean;
};

type PendingState = {
  id: number;
  pointerId: number;
  startX: number;
  startY: number;
  timer: number;
  cleanup: () => void;
};

/**
 * 作品管理网格：长按（或按住左上角手柄）拖动调整顺序。
 *
 * 性能约定：拖动期间不改 DOM 顺序、不触发 React 渲染、不读布局。
 * 位置全用 transform 表达，命中也用拖动开始时缓存好的 slot 几何做数学判定，
 * 因此每帧只有一次纯计算 + 一次写样式，松手时才真正重排并保存。
 */
export function SortableWorkGrid({
  works,
  enabled,
  onReorder,
  onEdit,
  onDelete,
}: Props) {
  const [order, setOrder] = useState<Work[]>(works);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<number, HTMLElement>());
  const orderRef = useRef(order);
  const drag = useRef<DragState | null>(null);
  const pending = useRef<PendingState | null>(null);
  const detach = useRef<(() => void) | null>(null);
  const frame = useRef<number | null>(null);
  const blockClick = useRef(false);
  /** 松手后需要等 React 提交完新顺序再清位移，避免闪回旧位置 */
  const pendingClear = useRef(false);

  orderRef.current = order;

  // 外部列表变化（重新加载、删除、保存失败回滚）时同步本地顺序；拖动过程中不打断。
  useEffect(() => {
    if (!drag.current && !pending.current) setOrder(works);
  }, [works]);

  useEffect(
    () => () => {
      pending.current?.cleanup();
      detach.current?.();
      if (frame.current) cancelAnimationFrame(frame.current);
      document.body.classList.remove("is-sorting");
    },
    [],
  );

  // 新顺序已经反映到 DOM（布局已按新顺序完成），这时再清 transform，视觉与松手瞬间一致。
  useLayoutEffect(() => {
    if (!pendingClear.current) return;
    pendingClear.current = false;
    cards.current.forEach((element) => {
      element.style.transition = "";
      element.style.transform = "";
    });
  });

  function clearFx(animate: boolean) {
    cards.current.forEach((element) => {
      element.style.transition = animate ? "transform 180ms ease" : "";
      element.style.transform = "";
    });
  }

  function placeDragged() {
    const state = drag.current;
    if (!state) return;
    const element = cards.current.get(state.id);
    if (!element) return;
    const home = state.home.get(state.id);
    const slot = home === undefined ? undefined : state.slots[home];
    if (!slot) return;
    const dx = state.clientX + window.scrollX - state.offsetX - slot.left;
    const dy = state.clientY + window.scrollY - state.offsetY - slot.top;
    element.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.02)`;
  }

  /** 按当前顺序把每张卡平移到它在新顺序中的位置（纯数学，无布局读取）。 */
  function applyLayout(animate: boolean) {
    const state = drag.current;
    if (!state) return;
    const transition = animate
      ? `transform ${FLIP_MS}ms cubic-bezier(0.2, 0.8, 0.3, 1)`
      : "none";
    orderRef.current.forEach((work, index) => {
      if (work.id === state.id) return;
      const element = cards.current.get(work.id);
      const home = state.home.get(work.id);
      if (!element || home === undefined) return;
      const from = state.slots[home];
      const to = state.slots[index];
      if (!from || !to) return;
      const dx = to.left - from.left;
      const dy = to.top - from.top;
      if (element.style.transition !== transition) element.style.transition = transition;
      element.style.transform = dx || dy ? `translate3d(${dx}px, ${dy}px, 0)` : "";
    });
  }

  /** 指针落在哪个 slot 上；命中格子在顺序里的位置变化时立即重排一次。 */
  function hitTest(clientX: number, clientY: number) {
    const state = drag.current;
    if (!state) return;
    const docX = clientX + window.scrollX;
    const docY = clientY + window.scrollY;
    let hit = -1;
    for (let index = 0; index < state.slots.length; index += 1) {
      const slot = state.slots[index];
      if (
        docX >= slot.left &&
        docX <= slot.left + slot.width &&
        docY >= slot.top &&
        docY <= slot.top + slot.height
      ) {
        hit = index;
        break;
      }
    }
    if (hit < 0) return;
    const current = orderRef.current;
    const from = current.findIndex((item) => item.id === state.id);
    if (from < 0 || from === hit) return;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(hit, 0, moved);
    orderRef.current = next;
    state.changed = true;
    applyLayout(true);
  }

  function tick() {
    const state = drag.current;
    if (!state) return;
    const edge = SCROLL_EDGE;
    const { innerHeight } = window;
    let delta = 0;
    if (state.clientY < edge) delta = -Math.ceil((edge - state.clientY) / 5);
    else if (state.clientY > innerHeight - edge)
      delta = Math.ceil((state.clientY - (innerHeight - edge)) / 5);
    if (delta) window.scrollBy(0, delta);
    placeDragged();
    hitTest(state.clientX, state.clientY);
    frame.current = requestAnimationFrame(tick);
  }

  function startDrag(id: number, clientX: number, clientY: number, pointerId: number) {
    const grid = gridRef.current;
    const element = cards.current.get(id);
    if (!grid || !element) return;

    // 只在开始时量一次几何：所有卡片的文档坐标位置 + 各自的原始 slot。
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const gridRect = grid.getBoundingClientRect();
    const slots: Slot[] = [];
    const home = new Map<number, number>();
    orderRef.current.forEach((work) => {
      const node = cards.current.get(work.id);
      if (!node) return;
      home.set(work.id, slots.length);
      slots.push({
        left: gridRect.left + scrollX + node.offsetLeft,
        top: gridRect.top + scrollY + node.offsetTop,
        width: node.offsetWidth,
        height: node.offsetHeight,
      });
    });

    const cardRect = element.getBoundingClientRect();
    drag.current = {
      id,
      pointerId,
      offsetX: clientX - cardRect.left,
      offsetY: clientY - cardRect.top,
      clientX,
      clientY,
      slots,
      home,
      changed: false,
    };
    element.style.transition = "none";
    placeDragged();
    setDraggingId(id);
    document.body.classList.add("is-sorting");

    const onMove = (event: PointerEvent) => {
      const state = drag.current;
      if (!state || event.pointerId !== state.pointerId) return;
      event.preventDefault();
      state.clientX = event.clientX;
      state.clientY = event.clientY;
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== drag.current?.pointerId) return;
      finishDrag(true);
    };
    const onCancel = () => finishDrag(true);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") finishDrag(false);
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    detach.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
    };
    frame.current = requestAnimationFrame(tick);
  }

  function finishDrag(commit: boolean) {
    const state = drag.current;
    detach.current?.();
    detach.current = null;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    drag.current = null;
    setDraggingId(null);
    document.body.classList.remove("is-sorting");

    if (state?.changed) {
      blockClick.current = true;
      window.setTimeout(() => {
        blockClick.current = false;
      }, 260);
      pendingClear.current = true;
      setOrder(orderRef.current);
      if (commit) onReorder(orderRef.current);
    } else {
      clearFx(true);
    }
  }

  function clearPending() {
    const state = pending.current;
    if (!state) return;
    window.clearTimeout(state.timer);
    state.cleanup();
    pending.current = null;
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>, id: number) {
    if (!enabled || event.button !== 0) return;
    // 卡片底部操作区（删除、编辑、预览）保留原生行为，避免误触发拖动。
    if (
      (event.target as HTMLElement).closest(
        ".icon-button, .admin-card-actions, .sort-handle",
      )
    )
      return;
    clearPending();
    const { pointerId, clientX, clientY } = event;
    const onMove = (moveEvent: PointerEvent) => {
      const state = pending.current;
      if (!state || moveEvent.pointerId !== pointerId) return;
      if (
        Math.hypot(moveEvent.clientX - state.startX, moveEvent.clientY - state.startY) >
        CANCEL_MOVE_PX
      ) {
        clearPending();
      }
    };
    const onUp = () => clearPending();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    pending.current = {
      id,
      pointerId,
      startX: clientX,
      startY: clientY,
      timer: window.setTimeout(() => {
        clearPending();
        startDrag(id, clientX, clientY, pointerId);
      }, LONG_PRESS_MS),
      cleanup,
    };
  }

  return (
    <div
      className={`sortable-grid${draggingId ? " is-dragging" : ""}`}
      ref={gridRef}
      onClickCapture={(event) => {
        if (!blockClick.current) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {order.map((work) => (
        <article
          className={`admin-work-card${enabled ? " is-sortable" : ""}${
            draggingId === work.id ? " is-dragging" : ""
          }`}
          key={work.id}
          data-work-id={work.id}
          ref={(node) => {
            if (node) cards.current.set(work.id, node);
            else cards.current.delete(work.id);
          }}
          onPointerDown={(event) => handlePointerDown(event, work.id)}
        >
          {enabled && (
            <button
              className="sort-handle"
              type="button"
              aria-label={`拖动调整 ${work.title} 的顺序`}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                clearPending();
                startDrag(work.id, event.clientX, event.clientY, event.pointerId);
              }}
            >
              <GripVertical size={15} />
            </button>
          )}
          <button
            className="admin-card-image"
            onClick={() => onEdit(work)}
            aria-label={`编辑 ${work.title}`}
          >
            <img
              src={thumbUrl(work.image_url, CARD_THUMB_WIDTH)}
              alt={work.title}
              loading="lazy"
              decoding="async"
              draggable={false}
            />
            <span>{photoUrls(work).length} 张照片</span>
            {Boolean(work.featured) && (
              <b>
                <Star size={12} fill="currentColor" />
                精选
              </b>
            )}
          </button>
          <div className="admin-card-info">
            <div>
              <button onClick={() => onEdit(work)}>
                <h3>{work.title}</h3>
              </button>
              <p>
                {work.category} · {work.location} · {work.year}
              </p>
            </div>
            <button
              className="icon-button delete"
              onClick={() => onDelete(work)}
              aria-label={`删除 ${work.title}`}
            >
              <Trash2 size={16} />
            </button>
          </div>
          <div className="admin-card-actions">
            <button onClick={() => onEdit(work)}>
              编辑作品 <ChevronRight size={14} />
            </button>
            <Link to={`/works/${work.id}`} target="_blank">
              <Eye size={14} />
              预览
            </Link>
          </div>
        </article>
      ))}
    </div>
  );
}
