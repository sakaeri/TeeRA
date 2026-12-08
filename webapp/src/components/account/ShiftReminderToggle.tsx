"use client";

import { useState, useTransition } from "react";
import { setShiftReminderAction } from "@/app/actions/account";
import { Switch } from "@/components/account/PushNotificationToggle";
import { InfoPopupButton } from "@/components/InfoPopupButton";

// スタッフの「シフト前のお知らせ（1時間前・当日の朝）」のオン／オフ
export function ShiftReminderToggle({ initialEnabled }: { initialEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [pending, startTransition] = useTransition();
  function toggle() {
    const next = !enabled;
    setEnabled(next);
    startTransition(async () => {
      await setShiftReminderAction(next);
    });
  }
  return (
    <div className="flex items-center justify-between gap-3" data-testid="shift-reminder-setting">
      <div className="flex items-center gap-1.5">
        <p className="text-sm font-semibold">シフト前のお知らせ</p>
        <InfoPopupButton title="シフト前のお知らせ">
          シフトの1時間前（時間が決まっていない日は当日の朝）に「まもなくシフト開始です」「本日のシフトがあります」をお知らせします。押すと打刻画面が開きます。オフにしても、時間の変更やシフトの取り消しなど大事なお知らせは届きます。
        </InfoPopupButton>
      </div>
      <Switch on={enabled} disabled={pending} onToggle={toggle} />
    </div>
  );
}
