import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { MessageSquare, Send, Star, X } from "lucide-react";
import { formatRelativeTime } from "@relay/shared";
import { fetchSiteReviews, postSiteReview } from "../lib/api";

const QUICK_TAGS = ["速度快", "价格划算", "缓存真省", "稳定不掉线", "Claude Code 好用", "偶发限流", "疑似降智"];

interface ReviewDrawerProps {
  domain: string;
  name: string;
  onClose: () => void;
  onSubmitted?: (rating: number) => void;
}

export function ReviewDrawer({ domain, name, onClose, onSubmitted }: ReviewDrawerProps) {
  const qc = useQueryClient();
  const [rating, setRating] = useState(5);
  const [authorLabel, setAuthorLabel] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const { data, isLoading } = useQuery({
    queryKey: ["site-reviews", domain],
    queryFn: () => fetchSiteReviews(domain),
    staleTime: 15_000,
  });

  const mut = useMutation({
    mutationFn: () =>
      postSiteReview(domain, {
        rating,
        authorLabel: authorLabel.trim() || "匿名用户",
        tags,
        comment: comment.trim(),
      }),
    onSuccess: () => {
      const submittedRating = rating;
      setComment("");
      setTags([]);
      setErr(null);
      setDoneMsg("已发布，感谢分享真实体验！");
      qc.invalidateQueries({ queryKey: ["site-reviews", domain] });
      qc.invalidateQueries({ queryKey: ["leaderboard"] });
      onSubmitted?.(submittedRating);
    },
    onError: (e: unknown) => {
      setErr(e instanceof Error ? e.message : "提交失败，请稍后重试");
    },
  });

  const reviews = data?.reviews ?? [];
  const avg =
    reviews.length > 0 ? Math.round((reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length) * 10) / 10 : null;

  const toggleTag = (t: string) => {
    setTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : prev.length < 4 ? [...prev, t] : prev));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setDoneMsg(null);
    if (comment.trim().length < 4) {
      setErr("请至少输入 4 个字的真实体验说明");
      return;
    }
    setErr(null);
    mut.mutate();
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[1px]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${name} 用户评价`}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[440px] flex-col bg-white shadow-2xl dark:bg-slate-900"
      >
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 shrink-0 text-blue-600" />
              <h2 className="truncate text-base font-extrabold text-slate-900 dark:text-white">{name} · 真实评论</h2>
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs text-slate-500">
              <span className="font-mono truncate">{domain}</span>
              <span>·</span>
              <Link
                href={`/site/${encodeURIComponent(domain)}`}
                onClick={onClose}
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                查看完整价目 →
              </Link>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭评论抽屉"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Summary Bar */}
        <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/50">
          <div className="flex items-center gap-2 tnum">
            {avg != null ? (
              <>
                <span className="inline-flex items-center gap-1 font-extrabold text-amber-600 dark:text-amber-400">
                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                  {avg.toFixed(1)}
                </span>
                <span className="text-slate-500">共 {reviews.length} 条真实评价</span>
              </>
            ) : (
              <span className="text-slate-500">暂无用户评价，来写第一条真实反馈</span>
            )}
          </div>
          <span className="text-[11px] text-slate-400">实时写入数据库</span>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Write Form */}
          <form
            onSubmit={handleSubmit}
            className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-950/40"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">打分</span>
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRating(n)}
                    aria-label={`${n} 星`}
                    className="p-0.5 transition-transform hover:scale-110"
                  >
                    <Star
                      className={`h-5 w-5 ${
                        n <= rating ? "fill-amber-400 text-amber-500" : "text-slate-300 dark:text-slate-700"
                      }`}
                    />
                  </button>
                ))}
                <span className="ml-1.5 text-xs font-bold text-amber-600 tnum">{rating}.0</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {QUICK_TAGS.map((t) => {
                const active = tags.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => toggleTag(t)}
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      active
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                maxLength={24}
                value={authorLabel}
                onChange={(e) => setAuthorLabel(e.target.value)}
                placeholder="昵称（可选，默认匿名）"
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <textarea
              rows={3}
              maxLength={400}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="说说真实体验：Claude / GPT 速度快不快、缓存省不省、稳不稳定、充值是否秒到…"
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs leading-relaxed focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
            />

            {err && <p className="text-xs font-medium text-rose-600">{err}</p>}
            {doneMsg && <p className="text-xs font-medium text-emerald-600">{doneMsg}</p>}

            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-400">{comment.trim().length} / 400 字</span>
              <button
                type="submit"
                disabled={mut.isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {mut.isPending ? "提交中…" : "发布真实评论"}
              </button>
            </div>
          </form>

          {/* Review List */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold text-slate-500">全部评论 ({reviews.length})</h3>
            {isLoading && <p className="py-6 text-center text-xs text-slate-400">正在加载评论…</p>}
            {!isLoading && reviews.length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-400 dark:border-slate-800">
                还没有人评价过 {name}，欢迎写下第一条真实使用反馈
              </div>
            )}
            {reviews.map((rv) => (
              <article
                key={rv.id}
                className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950/30"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100">{rv.authorLabel}</span>
                    <span className="inline-flex items-center gap-0.5 text-xs font-bold text-amber-600 tnum">
                      <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                      {rv.rating}.0
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400">{formatRelativeTime(rv.createdAt)}</span>
                </div>
                {rv.tags.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {rv.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                )}
                <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  {rv.comment}
                </p>
              </article>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
