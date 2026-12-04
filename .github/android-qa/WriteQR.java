import com.google.zxing.BarcodeFormat;
import com.google.zxing.qrcode.QRCodeWriter;
import java.awt.image.BufferedImage;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import javax.imageio.ImageIO;

class WriteQR {
    public static void main(String[] args) throws Exception {
        String text = Files.readString(Path.of(args[0])).strip();
        int size = 108, width = 640, height = 480;
        var matrix = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size);
        var img = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        var graphics = img.createGraphics();
        graphics.setColor(java.awt.Color.WHITE);
        graphics.fillRect(0, 0, width, height);
        graphics.dispose();
        for (int top : new int[]{8, 130, 252, 364}) {
            for (int left : new int[]{85, 266, 447}) {
                for (int y = 0; y < size; y++) {
                    for (int x = 0; x < size; x++) img.setRGB(left + x, top + y, matrix.get(x, y) ? 0x000000 : 0xffffff);
                }
            }
        }
        ImageIO.write(img, "png", new File(args[1]));
    }
}
