import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Follow the latest token while a reply is streaming.
 * Never runs a scroll loop — a perpetual pin cancels taps and hides short replies.
 * Listeners attach when the thread scroller mounts, not on the empty home screen.
 */
export function useStickToBottom(follow: boolean) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const followRef = useRef(follow);
  const lockUntilRef = useRef(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [, setBound] = useState(0);

  followRef.current = follow;

  const pin = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || !stickRef.current) return;
    const overflow = el.scrollHeight - el.clientHeight;
    if (overflow <= 4) {
      if (el.scrollTop !== 0) el.scrollTop = 0;
      return;
    }
    lockUntilRef.current = performance.now() + 180;
    el.scrollTop = overflow;
  }, []);

  const jump = useCallback(() => {
    stickRef.current = true;
    setShowJump(false);
    pin();
  }, [pin]);

  const arm = useCallback(() => {
    stickRef.current = true;
    setShowJump(false);
    pin();
  }, [pin]);

  const bindContent = useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node;
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!node) return;
    const ro = new ResizeObserver(() => {
      if (followRef.current && stickRef.current) pin();
    });
    ro.observe(node);
    observerRef.current = ro;
  }, [pin]);

  const bindScroller = useCallback((node: HTMLDivElement | null) => {
    const prev = scrollerRef.current;
    if (prev && (prev as HTMLDivElement & { __tycUnbind?: () => void }).__tycUnbind) {
      (prev as HTMLDivElement & { __tycUnbind?: () => void }).__tycUnbind?.();
    }
    scrollerRef.current = node;
    if (!node) return;

    const release = () => {
      if (performance.now() < lockUntilRef.current) return;
      const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
      const overflowing = node.scrollHeight > node.clientHeight + 24;
      if (gap > 72) {
        stickRef.current = false;
        setShowJump(overflowing);
      } else {
        stickRef.current = true;
        setShowJump(false);
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < -4) {
        stickRef.current = false;
        lockUntilRef.current = 0;
        if (node.scrollHeight > node.clientHeight + 24) setShowJump(true);
      }
    };

    node.addEventListener("scroll", release, { passive: true });
    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("touchmove", release, { passive: true });
    (node as HTMLDivElement & { __tycUnbind?: () => void }).__tycUnbind = () => {
      node.removeEventListener("scroll", release);
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("touchmove", release);
    };
    setBound((n) => n + 1);
  }, []);

  useEffect(() => {
    if (follow && stickRef.current) pin();
  }, [follow, pin]);

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
      const node = scrollerRef.current as (HTMLDivElement & { __tycUnbind?: () => void }) | null;
      node?.__tycUnbind?.();
    };
  }, []);

  return {
    scrollerRef: bindScroller,
    contentRef: bindContent,
    showJump,
    jump,
    arm,
    pin,
  };
}
