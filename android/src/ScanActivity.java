package ru.onbequick.bechat.sms;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.Gravity;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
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
        GatewayStyle style = new GatewayStyle(this);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        SurfaceView preview = new SurfaceView(this);
        root.addView(preview, new FrameLayout.LayoutParams(-1, -1));
        preview.getHolder().addCallback(this);
        root.addView(new ScanGuide(style), new FrameLayout.LayoutParams(-1, -1));
        LinearLayout banner = new LinearLayout(this);
        banner.setOrientation(LinearLayout.VERTICAL);
        banner.setPadding(style.dp(20), style.dp(18), style.dp(20), style.dp(18));
        banner.setBackground(style.shape(0xEC0C142B, 18, 0x4AB7C8FF));
        banner.addView(style.text("Сканирование QR-кода", 18, Color.WHITE, true));
        hint = style.text("Наведите камеру на QR-код из раздела SMS в BeQuick.", 14, 0xFFCED8F5, false);
        LinearLayout.LayoutParams detail = new LinearLayout.LayoutParams(-1, -2);
        detail.topMargin = style.dp(8);
        banner.addView(hint, detail);
        FrameLayout.LayoutParams info = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
        info.setMargins(style.dp(20), 0, style.dp(20), style.dp(24));
        root.addView(banner, info);
        Button cancel = style.button("Закрыть", false, this::finish);
        cancel.setTextColor(Color.WHITE);
        cancel.setBackground(style.shape(0xEC0C142B, 24, 0x4AB7C8FF));
        FrameLayout.LayoutParams close = new FrameLayout.LayoutParams(-2, style.dp(48), Gravity.TOP | Gravity.END);
        close.setMargins(0, style.dp(16), style.dp(20), 0);
        root.addView(cancel, close);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(root);
    }

    private static final class ScanGuide extends View {
        private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF guide = new RectF();
        private final int inset;

        ScanGuide(GatewayStyle style) {
            super(style.activity);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            inset = style.dp(56);
            stroke.setColor(0xFFDCE6FF);
            stroke.setStrokeWidth(style.dp(3));
            stroke.setStrokeCap(Paint.Cap.ROUND);
        }

        @Override protected void onDraw(Canvas canvas) {
            int width = getWidth();
            int height = getHeight();
            float size = Math.min(width - inset * 2f, height * .48f);
            if (size <= 0) return;
            float x = (width - size) / 2f;
            float y = (height - size) * .44f;
            guide.set(x, y, x + size, y + size);
            canvas.save();
            canvas.clipOutRect(guide);
            canvas.drawColor(0x75060A19);
            canvas.restore();
            float corner = size * .105f;
            mark(canvas, guide.left, guide.top, corner, corner);
            mark(canvas, guide.right, guide.top, -corner, corner);
            mark(canvas, guide.left, guide.bottom, corner, -corner);
            mark(canvas, guide.right, guide.bottom, -corner, -corner);
        }

        private void mark(Canvas canvas, float x, float y, float dx, float dy) {
            canvas.drawLine(x, y, x + dx, y, stroke);
            canvas.drawLine(x, y, x, y + dy, stroke);
        }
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
