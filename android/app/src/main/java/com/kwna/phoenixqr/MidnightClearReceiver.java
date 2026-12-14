package com.kwna.phoenixqr;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

// 자정 알람이 울리면 지난 QR이 들어간 잠금화면 배경을 원래대로 돌린다. 앱이 꺼져 있어도 시스템이 호출한다.
public class MidnightClearReceiver extends BroadcastReceiver {

    // 복원은 홈 배경 확인 때문에 1.5초쯤 걸려서 메인 스레드 밖에서 하고, 끝날 때까지 시스템에 알려 둔다.
    @Override
    public void onReceive(Context context, Intent intent) {
        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                LockBackup.restore(context);
            } catch (Exception ignored) {
                // 다음에 앱을 열면 웹 쪽에서 지난 QR을 다시 정리한다.
            } finally {
                pending.finish();
            }
        }).start();
    }
}
