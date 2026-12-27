"use client";

import { useEffect, useState, useTransition } from "react";
import { HeartIcon } from "@/components/HeartIcon";
import { PromoImageSlider } from "@/components/PromoImageSlider";
import { InfoPopupButton } from "@/components/InfoPopupButton";
import { useRouter } from "next/navigation";
import { redeemPromoItemAction, setPromoFavoriteAction } from "@/app/staff/points/actions";

type Item = {
  id: string;
  imageUrl: string;
  // 画像（最大5枚、1枚目＝imageUrl）
  imageUrls: string[];
  name: string;
  pointsCost: number;
  stock: number;
  description: string | null;
  // ほかの会社がフリー掲載にしている販促品の、出している会社の名前（所属先の分はnull）
  companyName?: string | null;
  // 登録日時（ISO）。「新しい順」の並べ替えに使う
  createdAt?: string;
};

// 商品一覧の並び順。おすすめ順＝会社が決めた順番
type SortKey = "recommended" | "pointsAsc" | "pointsDesc" | "newest";
const SORT_LABELS: Record<SortKey, string> = {
  recommended: "おすすめ順",
  pointsAsc: "ポイントが少ない順",
  pointsDesc: "ポイントが多い順",
  newest: "新しい順",
};
const SORT_STORAGE_KEY = "teera.promoSort";
function isSortKey(v: unknown): v is SortKey {
  return typeof v === "string" && v in SORT_LABELS;
}
function sortItems(list: Item[], key: SortKey): Item[] {
  if (key === "recommended") return list;
  const copy = [...list];
  if (key === "pointsAsc") copy.sort((a, b) => a.pointsCost - b.pointsCost);
  else if (key === "pointsDesc") copy.sort((a, b) => b.pointsCost - a.pointsCost);
  else copy.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return copy;
}
type Order = { id: string; itemName: string; itemImageUrl: string; pointsSpent: number; status: string; createdAt: string };
type Tier = {
  approvedCount: number;
  rankName: string;
  rankLevel: number;
  currentRate: number;
  tierStart: number;
  tierThreshold: number | null;
  nextRankName: string | null;
};

// ランクごとにバーの色味を変え、切り替わった実感を出す。
const RANK_FILL: Record<number, string> = {
  1: "linear-gradient(90deg, #9c6b45, #cd9868)",
  2: "linear-gradient(90deg, #8a94a0, #d6dde3)",
  3: "linear-gradient(90deg, var(--brand-accent), #f4dfa0)",
};

// ISO文字列を「M/D」形式に（タイムゾーンはブラウザのローカルでよい——表示用）。
function formatMD(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function FavoriteButton({ on, onToggle, className = "h-9 w-9" }: { on: boolean; onToggle: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label="お気に入り"
      aria-pressed={on}
      onClick={onToggle}
      className={`flex shrink-0 items-center justify-center rounded-full ${on ? "text-rose-500" : "text-muted"} ${className}`}
    >
      <HeartIcon filled={on} className="h-5 w-5" />
    </button>
  );
}

// お気に入りの商品まで、あと何ptか（ゲージつき）
function GoalProgress({ item, balance, pendingSince }: { item: Item; balance: number; pendingSince?: string }) {
  const remaining = item.pointsCost - balance;
  const label = pendingSince
    ? `${formatMD(pendingSince)}注文済み`
    : item.stock <= 0
      ? "在庫切れ"
      : remaining > 0
        ? `あと${remaining}pt`
        : "交換できます";
  const pct = Math.max(0, Math.min(100, (balance / Math.max(1, item.pointsCost)) * 100));
  return (
    <span className="block">
      <span className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-bold text-primary">{label}</span>
        <span className="tabular-nums text-muted">{item.pointsCost}pt</span>
      </span>
      <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-border">
        <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

export function StaffPointsView({
  balance,
  tier,
  items,
  publicItems = [],
  favoriteIds,
  orders,
  pendingOrders,
  savedAddress,
  savedPhone,
  savedRecipientName,
  savedPostalCode,
}: {
  balance: number;
  tier: Tier;
  items: Item[];
  // ほかの会社のフリー掲載の販促品
  publicItems?: Item[];
  // ❤️を押した商品のID
  favoriteIds: string[];
  orders: Order[];
  pendingOrders: Record<string, string>;
  savedAddress: string;
  savedPhone: string;
  savedRecipientName: string;
  savedPostalCode: string;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"list" | "favorites" | "orders">("list");
  const [favorites, setFavorites] = useState<Set<string>>(() => new Set(favoriteIds));
  function markFavorite(id: string, on: boolean) {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  // 押したらすぐ色を変え、保存できなかった時だけ戻す
  async function toggleFavorite(id: string) {
    const on = !favorites.has(id);
    markFavorite(id, on);
    const result = await setPromoFavoriteAction(id, on).catch(() => ({ error: "failed" }));
    if (result.error) markFavorite(id, !on);
  }
  const [sortKey, setSortKey] = useState<SortKey>("recommended");
  // 選んだ並び順は、この端末で覚えておく（次に開いた時もそのまま）
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SORT_STORAGE_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (isSortKey(saved)) setSortKey(saved);
    } catch {}
  }, []);
  function changeSort(key: SortKey) {
    setSortKey(key);
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, key);
    } catch {}
  }
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  // 交換できる商品だけでなく、交換不可（在庫切れ／pt不足）の商品も
  // 「これのために頑張ろう」で見られるよう、詳細ポップアップはタップ
  // すれば誰でも開ける。交換フォームはその中で条件を満たす時だけ出す。
  const [detailItem, setDetailItem] = useState<Item | null>(null);
  const [address, setAddress] = useState(savedAddress);
  const [phone, setPhone] = useState(savedPhone);
  const [recipientName, setRecipientName] = useState(savedRecipientName);
  const [postalCode, setPostalCode] = useState(savedPostalCode);

  function redeem(id: string) {
    // ほかの会社の販促品は、その会社に送り先が伝わることを確かめてから交換する
    const item = [...items, ...publicItems].find((i) => i.id === id);
    if (item?.companyName && !confirm(`${item.companyName}に、発送のための送り先（名前・住所・電話番号）が伝わります。交換しますか？`)) return;
    startTransition(async () => {
      const result = await redeemPromoItemAction(id, address, phone, recipientName, postalCode);
      if (result.error) {
        // モーダルを閉じてしまうと、その中にしか表示されないエラー文言が
        // 一度も見えないまま消えてしまう（誰かが先に在庫/ポイントを使い
        // 切った直後の失敗など）ため、失敗時は開いたままにする。
        setErrors((prev) => ({
          ...prev,
          [id]:
            result.error === "insufficient_points"
              ? "ポイントが不足しています。"
              : result.error === "redeem_conflict"
                ? "混み合っています。もう一度お試しください。"
                : result.error === "not_available"
                  ? "この販促品は交換できません。"
                  : "在庫がありません。",
        }));
        return;
      }
      // pendingOrdersはサーバー側の最新の注文状況から計算されるため、
      // 画面に反映するにはサーバーコンポーネントの再取得が必要。
      router.refresh();
      setDetailItem(null);
    });
  }

  function openDetail(i: Item) {
    // 前回この商品の交換に失敗した時のエラー文言が、状況が変わった後（在庫が
    // 戻った等）に再度開いた時まで残ってしまわないよう、開くたびにクリアする。
    setErrors((prev) => ({ ...prev, [i.id]: "" }));
    setDetailItem(i);
  }

  // お気に入りは、交換に近い（ポイントが少ない）順
  const favoriteItems = sortItems(
    [...items, ...publicItems].filter((i) => favorites.has(i.id)),
    "pointsAsc",
  );
  // 上に出す目標は1つだけ。もう注文した物と在庫切れは目標にしない
  const goal = favoriteItems.find((i) => i.stock > 0 && !pendingOrders[i.id]);

  function renderGrid(list: Item[], emptyText: string) {
    return (
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          {list.map((i) => {
            const pendingSince = pendingOrders[i.id];
            const outOfStock = i.stock <= 0;
            return (
              <li key={i.id} className="relative">
                <button
                  type="button"
                  onClick={() => openDetail(i)}
                  className="flex h-full w-full flex-col rounded-xl border border-border bg-white/60 p-1.5 text-left text-sm hover:border-primary"
                >
                  <div className="relative mb-2 aspect-square w-full overflow-hidden rounded-lg bg-background">
                    {i.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={i.imageUrl} alt="" className="h-full w-full object-cover" />
                    ) : null}
                    <span className="absolute left-1 top-1 rounded bg-primary/85 px-1 py-px text-[10px] font-bold tabular-nums text-primary-foreground">
                      {i.pointsCost}pt
                    </span>
                  </div>
                  <div className="line-clamp-2 text-xs font-medium leading-snug">{i.name}</div>
                  {i.companyName ? (
                    <p className="truncate text-[11px] text-muted" data-testid="promo-card-company">
                      提供：{i.companyName}
                    </p>
                  ) : null}
                  {pendingSince || outOfStock ? (
                    <p className="text-[11px] text-muted">
                      {pendingSince ? `${formatMD(pendingSince)}注文済み` : "在庫切れ"}
                    </p>
                  ) : null}
                </button>
                <FavoriteButton
                  on={favorites.has(i.id)}
                  onToggle={() => toggleFavorite(i.id)}
                  className="absolute right-2 top-2 h-8 w-8 bg-white/90 shadow"
                />
              </li>
            );
          })}
          {list.length === 0 && emptyText ? <p className="col-span-full text-center text-muted">{emptyText}</p> : null}
        </ul>
    );
  }

  const tierThreshold = tier.tierThreshold;
  const isMaxRank = tierThreshold === null;
  const tierTotal = isMaxRank ? null : tierThreshold - tier.tierStart;
  const tierProgress = isMaxRank ? null : tier.approvedCount - tier.tierStart;
  const fillPct = isMaxRank ? 100 : Math.min(100, ((tierProgress as number) / (tierTotal as number)) * 100);
  const remaining = isMaxRank ? 0 : tierThreshold - tier.approvedCount;

  return (
    <div className="flex flex-col gap-6">
      <section className="relative overflow-hidden rounded-3xl bg-primary text-primary-foreground shadow-lg">
        <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-accent/20" />
        <div className="pointer-events-none absolute -bottom-16 -left-16 h-48 w-48 rounded-full bg-white/5" />

        <div className="relative px-8 pb-7 pt-8 text-center">
          <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-accent font-serif-jp text-2xl font-bold text-primary shadow-md ring-4 ring-white/10">
            T
          </div>
          <p className="text-xs uppercase tracking-widest text-primary-foreground/60">保有ポイント</p>
          <p className="mt-1 font-serif-jp text-5xl font-bold">
            {balance}
            <span className="ml-2 text-xl font-normal text-primary-foreground/70">pt</span>
          </p>
          <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-1.5 text-xs">
            <span className="flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-bold text-primary">
              Lv.{tier.rankLevel}
            </span>
            {/* スマホでも1行に収まるよう短く・折り返さない */}
            <span className="whitespace-nowrap font-serif-jp font-bold text-accent">{tier.rankName}</span>
            <span className="text-primary-foreground/30">｜</span>
            <span className="whitespace-nowrap text-primary-foreground/65">承認1件 {tier.currentRate}pt</span>
          </div>
        </div>

        <div className="relative mx-8 border-t border-white/15" />

        <div className="relative px-8 pb-7 pt-5 text-left">
          <div className="mb-3.5 flex items-baseline justify-between gap-3">
            <span className="text-xs font-bold text-primary-foreground/85">承認された業務報告</span>
            <span className="text-[11px] tabular-nums text-primary-foreground/60">
              {isMaxRank ? `承認済み ${tier.approvedCount}件` : `${tier.approvedCount} / ${tierThreshold}件`}
            </span>
          </div>
          <div className="relative h-2.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-700"
              style={{ width: `${fillPct}%`, background: RANK_FILL[tier.rankLevel] ?? RANK_FILL[1] }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px] text-primary-foreground/55">
            <span>
              現在：<strong className="font-bold text-primary-foreground/85">{tier.rankName}</strong>
            </span>
            <span>
              {isMaxRank ? (
                <strong className="font-bold text-accent">MAX</strong>
              ) : (
                <>
                  次へ：<strong className="font-bold text-primary-foreground/85">{tier.nextRankName}</strong>
                </>
              )}
            </span>
          </div>
          {isMaxRank ? (
            <p className="mt-4 text-[13px] text-primary-foreground/90">
              <strong className="font-bold text-accent">{tier.rankName}</strong>
              ――TeeRAメンバーの最高ランクに到達しています
            </p>
          ) : (
            <p className="mt-4 text-[13px] text-primary-foreground/90">
              次のランク「<strong className="font-bold text-accent">{tier.nextRankName}</strong>」まであと
              <strong className="font-bold text-accent">{remaining}</strong>件
            </p>
          )}
          <p className="mt-2 text-[11px] text-primary-foreground/55" data-testid="points-earn-note">
            自分で出した業務報告が承認されると付きます（会社が代わりに入力した分は付きません）
          </p>
        </div>
      </section>

      {goal ? (
        <button
          type="button"
          onClick={() => openDetail(goal)}
          data-testid="promo-goal"
          className="flex w-full items-center gap-3 rounded-2xl border border-accent/50 bg-white p-3 text-left hover:border-accent"
        >
          <PromoThumb url={goal.imageUrl} />
          <span className="min-w-0 flex-1">
            <span className="mb-1 flex items-center gap-1 text-sm font-semibold">
              <HeartIcon filled className="h-3.5 w-3.5 shrink-0 text-rose-500" />
              <span className="truncate">{goal.name}</span>
            </span>
            <GoalProgress item={goal} balance={balance} />
          </span>
        </button>
      ) : null}

      <div className="flex gap-1 border-b border-border">
        <button
          type="button"
          onClick={() => setTab("list")}
          className={`border-b-2 px-3 py-2 text-sm font-semibold ${tab === "list" ? "border-accent text-primary" : "border-transparent text-muted"}`}
        >
          商品一覧
        </button>
        <button
          type="button"
          onClick={() => setTab("favorites")}
          className={`border-b-2 px-3 py-2 text-sm font-semibold ${tab === "favorites" ? "border-accent text-primary" : "border-transparent text-muted"}`}
        >
          お気に入り
        </button>
        <button
          type="button"
          onClick={() => setTab("orders")}
          className={`border-b-2 px-3 py-2 text-sm font-semibold ${tab === "orders" ? "border-accent text-primary" : "border-transparent text-muted"}`}
        >
          交換履歴
        </button>
      </div>

      {tab === "list" ? (
        <div className="flex flex-col gap-3">
          {items.length + publicItems.length > 1 || publicItems.length > 0 ? (
            <div className="flex items-center justify-end gap-1.5">
              {publicItems.length > 0 ? (
                <InfoPopupButton title="ほかの会社の販促品">
                  <p>「提供：〇〇」と出ている商品は、TeeRAのほかの会社がフリー掲載している販促品です。ポイントはどの会社で貯めた分でも使えます。</p>
                  <p className="mt-2">交換すると、発送のために送り先（名前・住所・電話番号）が提供の会社に伝わります。</p>
                </InfoPopupButton>
              ) : null}
              {items.length + publicItems.length > 1 ? (
                <select
                  value={sortKey}
                  onChange={(e) => changeSort(isSortKey(e.target.value) ? e.target.value : "recommended")}
                  aria-label="並び順"
                  data-testid="promo-sort"
                  className="rounded-lg border border-border bg-white px-2 py-1 text-xs text-foreground"
                >
                  {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                    <option key={k} value={k}>
                      {SORT_LABELS[k]}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          ) : null}
          {/* 所属先の分とほかの会社のフリー掲載を1つの一覧に。おすすめ順は所属先が先、ほかの会社の分にはカードに「提供：」が出る */}
          <div data-testid="promo-list">{renderGrid(sortItems([...items, ...publicItems], sortKey), "商品がありません。")}</div>
        </div>
      ) : tab === "favorites" ? (
        <ul className="flex flex-col gap-2" data-testid="promo-favorites">
          {favoriteItems.map((i) => (
            <li key={i.id} className="flex items-center gap-1 rounded-xl border border-border bg-white/60 pr-1.5">
              <button type="button" onClick={() => openDetail(i)} className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left">
                <PromoThumb url={i.imageUrl} />
                <span className="min-w-0 flex-1">
                  <span className="mb-1 block truncate text-sm font-medium">{i.name}</span>
                  <GoalProgress item={i} balance={balance} pendingSince={pendingOrders[i.id]} />
                </span>
              </button>
              <FavoriteButton on onToggle={() => toggleFavorite(i.id)} />
            </li>
          ))}
          {favoriteItems.length === 0 ? <p className="py-4 text-center text-sm text-muted">欲しい商品の♡を押すと、ここに出ます。</p> : null}
        </ul>
      ) : (
        <ul className="flex flex-col gap-2">
          {orders.map((o) => (
            <li key={o.id} className="flex items-center gap-3 rounded-lg border border-border/60 p-3 text-sm">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={o.itemImageUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
              <span className="flex-1">{o.itemName}</span>
              <span className="text-muted">
                {o.pointsSpent}pt ／ {o.status === "SHIPPED" ? "発送済み" : "発送待ち"}
              </span>
            </li>
          ))}
          {orders.length === 0 ? <p className="text-center text-muted">交換履歴はありません。</p> : null}
        </ul>
      )}

      {detailItem ? (
        <ItemDetailModal
          key={detailItem.id}
          item={detailItem}
          favorite={favorites.has(detailItem.id)}
          onToggleFavorite={() => toggleFavorite(detailItem.id)}
          balance={balance}
          pending={pending}
          pendingSince={pendingOrders[detailItem.id]}
          error={errors[detailItem.id]}
          address={address}
          phone={phone}
          recipientName={recipientName}
          postalCode={postalCode}
          onAddressChange={setAddress}
          onPhoneChange={setPhone}
          onRecipientNameChange={setRecipientName}
          onPostalCodeChange={setPostalCode}
          onRedeem={() => redeem(detailItem.id)}
          onClose={() => setDetailItem(null)}
        />
      ) : null}
    </div>
  );
}

function PromoThumb({ url }: { url: string }) {
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" className="h-14 w-14 shrink-0 rounded-lg bg-background object-cover" />
  ) : (
    <span className="h-14 w-14 shrink-0 rounded-lg bg-background" />
  );
}

function ItemDetailModal({
  item,
  favorite,
  onToggleFavorite,
  balance,
  pending,
  pendingSince,
  error,
  address,
  phone,
  recipientName,
  postalCode,
  onAddressChange,
  onPhoneChange,
  onRecipientNameChange,
  onPostalCodeChange,
  onRedeem,
  onClose,
}: {
  item: Item;
  favorite: boolean;
  onToggleFavorite: () => void;
  balance: number;
  pending: boolean;
  pendingSince?: string;
  error?: string;
  address: string;
  phone: string;
  recipientName: string;
  postalCode: string;
  onAddressChange: (v: string) => void;
  onPhoneChange: (v: string) => void;
  onRecipientNameChange: (v: string) => void;
  onPostalCodeChange: (v: string) => void;
  onRedeem: () => void;
  onClose: () => void;
}) {
  const outOfStock = item.stock <= 0;
  const insufficientPoints = balance < item.pointsCost;
  const canRedeem = !pendingSince && !outOfStock && !insufficientPoints;
  const images = item.imageUrls.length > 0 ? item.imageUrls : [item.imageUrl];

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        className="max-h-popup w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-serif-jp text-lg font-bold text-primary">{item.name}</h3>
          <button type="button" onClick={onClose} className="text-muted">
            ✕
          </button>
        </div>
        {item.companyName ? <p className="-mt-2 mb-3 text-xs text-muted">提供：{item.companyName}（発送もこの会社がします）</p> : null}
        <PromoImageSlider images={images} />
        <div className="mb-1 flex items-center justify-between">
          <p className="font-serif-jp text-lg font-bold text-primary">{item.pointsCost}pt</p>
          <FavoriteButton on={favorite} onToggle={onToggleFavorite} />
        </div>
        {item.description ? <p className="mb-3 whitespace-pre-line text-sm text-muted">{item.description}</p> : null}

        {!canRedeem ? (
          <button
            type="button"
            disabled
            className="w-full cursor-not-allowed rounded-lg bg-border px-4 py-2 text-sm font-semibold text-muted"
          >
            {pendingSince
              ? `${formatMD(pendingSince)}注文済み — 発送までしばらくお待ちください`
              : outOfStock
                ? "現在在庫切れです"
                : `あと${item.pointsCost - balance}pt貯めると交換できます`}
          </button>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm">お届け先を入力して交換してください。</p>
            <label className="flex flex-col gap-1 text-xs">
              お届け先のお名前
              <input
                type="text"
                value={recipientName}
                onChange={(e) => onRecipientNameChange(e.target.value)}
                placeholder="例：山田 太郎"
                className="rounded-lg border border-border px-2 py-2 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              郵便番号
              <input
                type="text"
                value={postalCode}
                onChange={(e) => onPostalCodeChange(e.target.value)}
                placeholder="例：123-4567"
                className="rounded-lg border border-border px-2 py-2 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              住所
              <input
                type="text"
                value={address}
                onChange={(e) => onAddressChange(e.target.value)}
                placeholder="例：東京都渋谷区〇〇1-2-3"
                className="rounded-lg border border-border px-2 py-2 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              電話番号
              <input
                type="text"
                value={phone}
                onChange={(e) => onPhoneChange(e.target.value)}
                placeholder="例：090-1234-5678"
                className="rounded-lg border border-border px-2 py-2 text-sm"
              />
            </label>
            {error ? <p className="text-xs text-red-600">{error}</p> : null}
            <button
              type="button"
              disabled={pending || !recipientName.trim() || !postalCode.trim() || !address.trim() || !phone.trim()}
              onClick={onRedeem}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              この内容で交換する
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
