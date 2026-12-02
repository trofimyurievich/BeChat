package ru.onbequick.bechat.sms;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.view.Gravity;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@SuppressWarnings("deprecation")
public final class ScanActivity extends Activity implements SurfaceHolder.Callback {
    private Camera camera;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private TextView hint;

    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        SurfaceView preview = new SurfaceView(this);
        root.addView(preview, new FrameLayout.LayoutParams(-1, -1));
        preview.getHolder().addCallback(this);
        hint = new TextView(this);
        hint.setGravity(Gravity.CENTER);
        hint.setTextColor(Color.WHITE);
        hint.setTextSize(17);
        hint.setText("Наведите камеру на QR-код из BeQuick");
        hint.setBackgroundColor(0xD90C142B);
        FrameLayout.LayoutParams banner = new FrameLayout.LayoutParams(-1, getResources().getDisplayMetrics().heightPixels / 9, Gravity.BOTTOM);
        root.addView(hint, banner);
        Button cancel = new Button(this);
        cancel.setText("Закрыть");
        cancel.setOnClickListener(v -> finish());
        root.addView(cancel, new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.END));
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(root);
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        try {
            int chosen = 0;
            Camera.CameraInfo info = new Camera.CameraInfo();
            for (int i = 0; i < Camera.getNumberOfCameras(); i++) {
                Camera.getCameraInfo(i, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) { chosen = i; break; }
            }
            Camera.getCameraInfo(chosen, info);
            camera = Camera.open(chosen);
            camera.setDisplayOrientation(info.orientation);
            Camera.Parameters params = camera.getParameters();
            Camera.Size preferred = params.getSupportedPreviewSizes().stream().min(java.util.Comparator.comparingInt(
                size -> Math.abs(size.width - 1280) + Math.abs(size.height - 720))).orElse(params.getPreviewSize());
            params.setPreviewSize(preferred.width, preferred.height);
            if (params.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            camera.setParameters(params);
            camera.setPreviewDisplay(holder);
            camera.startPreview();
            nextFrame();
        } catch (Exception error) {
            release();
            hint.setText("Камера недоступна. Закройте сканер и введите код вручную.");
        }
    }

    private void nextFrame() {
        Camera current = camera;
        if (current == null || isFinishing()) return;
        current.setOneShotPreviewCallback((data, source) -> {
            if (source != camera || worker.isShutdown()) return;
            Camera.Size size = source.getParameters().getPreviewSize();
            worker.execute(() -> {
                String found = "";
                try {
                    PlanarYUVLuminanceSource pixels = new PlanarYUVLuminanceSource(data, size.width, size.height,
                        0, 0, size.width, size.height, false);
                    found = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(pixels))).getText();
                } catch (Exception ignored) {}
                final String result = found;
                runOnUiThread(() -> {
                    if (camera != source || isFinishing()) return;
                    if (result.matches("bechat-sms:[A-Za-z0-9_-]{43}")) {
                        setResult(RESULT_OK, new Intent().putExtra("code", result.substring("bechat-sms:".length())));
                        finish();
                    } else {
                        if (!result.isEmpty()) hint.setText("Нужен QR-код из раздела SMS в BeQuick");
                        nextFrame();
                    }
                });
            });
        });
    }

    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}
    @Override public void surfaceDestroyed(SurfaceHolder holder) { release(); }
    private void release() {
        if (camera == null) return;
        camera.setOneShotPreviewCallback(null);
        camera.release();
        camera = null;
    }
    @Override public void onDestroy() { release(); worker.shutdownNow(); super.onDestroy(); }
}
