import { ChevronRight, Eye, GripVertical, Star, Trash2 } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Link } from "react-router-dom";
import { photoUrls, type Work } from "../lib/api";

const LONG_PRESS_MS = 320;
const CANCEL_MOVE_PX = 10;

type Props = {
  works: Work[];
  enabled: boolean;
  onReorder: (next: Work[]) => void;
  onEdit: (work: Work) => void;
  onDelete: (work: Work) => void;
};

type DragState = {
  id: number;
  pointerId: number;
  grabX: number;
  grabY: number;
  x: number;
  y: number;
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
 * 拖动时被拖卡片跟随指针，其他卡片平滑让位；松手后把新顺序回传给父组件保存。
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
  const flipRects = useRef<Map<number, DOMRect> | null>(null);
  const scrollFrame = useRef<number | null>(null);
  const blockClick = useRef(false);

  orderRef.current = order;

  // 外部列表变化（重新加载、删除）时同步本地顺序；拖动过程中不打断。
  useEffect(() => {
    if (!drag.current && !pending.current) setOrder(works);
  }, [works]);

  useEffect(
    () => () => {
      pending.current?.cleanup();
      detach.current?.();
      if (scrollFrame.current) cancelAnimationFrame(scrollFrame.current);
      document.body.classList.remove("is-sorting");
    },
    [],
  );

  // FLIP：顺序变化后让未拖动的卡片从旧位置平滑滑到新位置。
  useLayoutEffect(() => {
    const before = flipRects.current;
    if (!before) return;
    flipRects.current = null;
    cards.current.forEach((element, id) => {
      if (id === drag.current?.id) return;
      const from = before.get(id);
      if (!from) return;
      const to = element.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (!dx && !dy) return;
      element.style.transition = "none";
      element.style.transform = `translate(${dx}px, ${dy}px)`;
      requestAnimationFrame(() => {
        element.style.transition =
          "transform 220ms cubic-bezier(0.2, 0.8, 0.3, 1)";
        element.style.transform = "translate(0px, 0px)";
      });
    });
  });

  function placeDragged() {
    const state = drag.current;
    const grid = gridRef.current;
    if (!state || !grid) return;
    const element = cards.current.get(state.id);
    if (!element) return;
    const gridRect = grid.getBoundingClientRect();
    const dx =
      state.x - state.grabX - (gridRect.left + element.offsetLeft);
    const dy = state.y - state.grabY - (gridRect.top + element.offsetTop);
    element.style.transform = `translate(${dx}px, ${dy}px) scale(1.02)`;
  }

  function swapWith(targetId: number) {
    const state = drag.current;
    if (!state) return;
    const current = orderRef.current;
    const from = current.findIndex((item) => item.id === state.id);
    const to = current.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const rects = new Map<number, DOMRect>();
    cards.current.forEach((node, id) => rects.set(id, node.getBoundingClientRect()));
    flipRects.current = rects;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    orderRef.current = next;
    setOrder(next);
    state.changed = true;
    requestAnimationFrame(placeDragged);
  }

  // 指针靠近视口上下边缘时自动滚动，并持续判定指针下的目标卡片。
  function followPointer(x: number, y: number) {
    const state = drag.current;
    if (!state) return;
    state.x = x;
    state.y = y;
    placeDragged();
    const under = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-work-id]");
    const targetId = Number(under?.dataset.workId);
    if (targetId && targetId !== state.id) swapWith(targetId);
  }

  function autoScroll() {
    const state = drag.current;
    if (!state) return;
    const edge = 96;
    const { innerHeight } = window;
    let delta = 0;
    if (state.y < edge) delta = -Math.ceil((edge - state.y) / 5);
    else if (state.y > innerHeight - edge)
      delta = Math.ceil((state.y - (innerHeight - edge)) / 5);
    if (delta) {
      window.scrollBy(0, delta);
      followPointer(state.x, state.y);
    }
    scrollFrame.current = requestAnimationFrame(autoScroll);
  }

  function startDrag(id: number, x: number, y: number, pointerId: number) {
    const element = cards.current.get(id);
    if (!element) return;
    const rect = element.getBoundingClientRect();
    drag.current = {
      id,
      pointerId,
      grabX: x - rect.left,
      grabY: y - rect.top,
      x,
      y,
      changed: false,
    };
    setDraggingId(id);
    document.body.classList.add("is-sorting");
    element.style.transition = "none";
    placeDragged();

    const onMove = (event: PointerEvent) => {
      const state = drag.current;
      if (!state || event.pointerId !== state.pointerId) return;
      event.preventDefault();
      followPointer(event.clientX, event.clientY);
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
    scrollFrame.current = requestAnimationFrame(autoScroll);
  }

  function finishDrag(commit: boolean) {
    const state = drag.current;
    detach.current?.();
    detach.current = null;
    if (scrollFrame.current) {
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = null;
    }
    drag.current = null;
    setDraggingId(null);
    document.body.classList.remove("is-sorting");
    const element = state ? cards.current.get(state.id) : null;
    if (element) {
      element.style.transition = "transform 200ms ease";
      element.style.transform = "translate(0px, 0px)";
    }
    if (state?.changed) {
      blockClick.current = true;
      window.setTimeout(() => {
        blockClick.current = false;
      }, 260);
      if (commit) onReorder(orderRef.current);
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
            <img src={work.image_url} alt={work.title} />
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
