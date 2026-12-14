package com.kwna.phoenixqr;

import android.app.WallpaperManager;
import android.content.Context;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;

// QR을 올리기 전 잠금화면 배경을 앱 안에 복사해 두고, 내릴 때 그 그림을 다시 넣는다.
// 삼성 One UI는 잠금 전용 배경을 지우면 홈 배경이 아니라 삼성 기본 잠금화면으로 초기화해서(S20 One UI 5.1 실측),
// 지우기만 해서는 원래대로 돌아가지 않는다. 다만 Android 11+에서 현재 배경 그림을 읽으려면 '모든 파일 접근' 권한이 필요하다.
// 권한이 없거나 그림을 읽지 못하면 예전처럼 잠금 전용 배경을 지운다.
final class LockBackup {

    private LockBackup() {}

    private static File file(Context context) {
        return new File(context.getNoBackupFilesDir(), "lock-wallpaper-backup");
    }

    static boolean canRead() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && Environment.isExternalStorageManager();
    }

    // 이미 백업이 있으면 지금 잠금화면은 우리 QR이므로 다시 복사하지 않는다.
    static void saveIfNeeded(Context context) {
        File out = file(context);
        if (out.exists() || !canRead()) return;
        WallpaperManager wm = WallpaperManager.getInstance(context);
        // 잠금 전용 배경이 없으면 홈 배경을 잠금화면에도 쓰고 있는 것이다.
        ParcelFileDescriptor pfd = wm.getWallpaperFile(WallpaperManager.FLAG_LOCK);
        if (pfd == null) pfd = wm.getWallpaperFile(WallpaperManager.FLAG_SYSTEM);
        if (pfd == null) return;
        try (InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pfd); OutputStream os = new FileOutputStream(out)) {
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) os.write(buf, 0, n);
        } catch (Exception e) {
            out.delete();
        }
    }

    interface Op {
        void run() throws Exception;
    }

    // 잠금 배경만 바꿨는데 홈 배경까지 바뀌는 기기가 있다(친구 S24 울트라에서 홈도 검게 됨, 원인 미확인).
    // 바꾸기 전 홈 배경을 읽어 두고, 바꾼 뒤 시스템이 처리를 마칠 때까지 잠깐 기다렸다가 달라졌으면 되돌린다.
    // 삼성은 잠금 배경을 지우고 1초쯤 뒤에 초기화해서(S20 실측) 1.5초 기다린다. 호출한 스레드를 그만큼 붙잡는다.
    // 홈이 동영상·라이브 배경이면 그림 파일이 없어서 지키지 못한다.
    static void keepHome(Context context, Op op) throws Exception {
        WallpaperManager wm = WallpaperManager.getInstance(context);
        byte[] before = canRead() ? read(wm.getWallpaperFile(WallpaperManager.FLAG_SYSTEM)) : null;
        op.run();
        if (before == null) return;
        Thread.sleep(1500);
        if (!Arrays.equals(before, read(wm.getWallpaperFile(WallpaperManager.FLAG_SYSTEM)))) {
            wm.setStream(new ByteArrayInputStream(before), null, true, WallpaperManager.FLAG_SYSTEM);
        }
    }

    private static byte[] read(ParcelFileDescriptor pfd) {
        if (pfd == null) return null;
        try (InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pfd); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    static void restore(Context context) throws Exception {
        keepHome(context, () -> restoreLock(context));
    }

    private static void restoreLock(Context context) throws Exception {
        WallpaperManager wm = WallpaperManager.getInstance(context);
        File in = file(context);
        if (!in.exists()) {
            wm.clear(WallpaperManager.FLAG_LOCK);
            return;
        }
        try (InputStream is = new FileInputStream(in)) {
            wm.setStream(is, null, true, WallpaperManager.FLAG_LOCK);
        }
        in.delete();
    }
}
