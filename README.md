# VisionBox (`rawscans.pages.dev`) — Dịch Manga, Context 8 phần & Dịch hàng loạt

Ứng dụng web chạy hoàn toàn trên **Cloudflare Pages + Pages Functions** (tên miền mặc định `https://rawscans.pages.dev`), gồm 4 phân hệ thống nhất:
- **Dịch manga đa tab (`index.html`)**: giữ nguyên bảng màu đặc trưng VisionBox (`#14161c` than đen · `#1c1f28` panel · `#e2483d` đỏ son) kèm hiệu ứng chuyển đổi giao diện Sáng/Tối lan tròn mượt mà, hỗ trợ **nhiều tab tương ứng từng chương**, khung ảnh cố định không sinh thanh trượt dọc, xử lý Gemini API đa luồng không nghẽn UI, xuất `.txt` / `.docx` / song ngữ (`*raw` trên cùng 1 hàng).
- **Context (`context.html`)**: quét ảnh song song đa luồng + đối chiếu nhân vật chính chủ AniList/Jikan để dựng hồ sơ ngữ cảnh 8 phần chuẩn xưng hô tiếng Việt.
- **Dịch hàng loạt (`batch.html`)**: nạp thư mục nhiều chương / `.cbz` / `.zip` để OCR và dịch song song theo số API key có sẵn, tích hợp cơ chế timeout chống treo.
- **Xóa chữ (`clean.html`)**: tô lên chữ, Gemini hoặc LaMa vẽ lại riêng khung đó rồi ghép về đúng vị trí; phần còn lại và kích thước trang giữ nguyên.

---

## 1. Hướng dẫn Deploy lên `rawscans.pages.dev` (Cloudflare Pages)

### Cách 1 (Khuyên dùng): Kết nối GitHub trên Cloudflare Dashboard
> [!IMPORTANT]
> Phải tạo dự án ở mục **Pages**, **KHÔNG** tạo ở mục **Workers** (bên Workers không có ô *Build output directory* và sẽ báo lỗi `Missing entry-point`). Nếu trên repo GitHub đang gắn nhầm một Worker cũ, hãy vào Worker đó → **Settings → General → Delete** (hoặc tháo Git integration của Worker) để chỉ giữ lại dự án **Pages**.

1. Đẩy toàn bộ mã nguồn dự án (giải nén từ file `.zip`) lên repo GitHub của bạn (nhánh `main`).
2. Vào **Cloudflare Dashboard → Compute (Workers) → Workers & Pages → Create application → Pages → Import an existing Git repository**.
3. Chọn đúng repo GitHub và điền thông số:
   - **Project name**: `rawscans` *(nhận tên miền `https://rawscans.pages.dev`)*
   - **Production branch**: `main`
   - **Framework preset**: `None`
   - **Build command**: `npm run build`
   - **Build output directory**: `public`
4. Bấm **Save and Deploy**. Cloudflare sẽ tự chạy `npm run build` (đóng dấu mã băm phiên bản mới vào `public/sw.js` để trình duyệt tự nhận bản cập nhật) và kích hoạt Cloudflare Pages Functions trong `functions/api/*`.

### Cách 2: Deploy trực tiếp bằng Wrangler CLI
```bash
npm install
npx wrangler login
npx wrangler pages project create rawscans --production-branch=main
npm run deploy
```

### Chạy thử trên máy cá nhân (Local Dev)
Cần Node.js 22 trở lên. Trên Windows, nếu server báo `access violation in the runtime` thì cập nhật [Visual C++ Redistributable x64](https://aka.ms/vs/17/release/vc_redist.x64.exe).
```bash
npm install
npm run dev
# Mở trình duyệt tại http://localhost:8788
```

---

## 2. Hướng dẫn Sử dụng Nhanh

### A. `Dịch manga` (`index.html`)
1. Bấm **`⚙ Nâng cao`** để dán **1 hoặc nhiều Gemini API Key** (mỗi dòng 1 key) và bật/chọn hồ sơ ngữ cảnh.
2. Tạo/đổi tên các **Tab chương** ngay phía trên vùng thả ảnh (`+ Thêm tab`, `✎` đổi tên, `×` đóng tab).
3. Kéo thả ảnh, `.cbz`, `.zip` vào khung → chọn **`OCR + Translate all`**. Kéo thanh chia cột ảnh (`160–680px`) thoải mái mà không sinh thanh cuộn dọc.

### B. `Context` (`context.html`) & `Dịch hàng loạt` (`batch.html`)
- **Context**: dựng hồ sơ ngữ cảnh 8 phần chuyên sâu từ ảnh chương truyện + dữ liệu nhân vật chính chủ; mọi hồ sơ tạo hoặc nạp tại đây đều dùng chung tức thì cho cả `Dịch manga` và `Dịch hàng loạt`.
- **Dịch hàng loạt**: OCR + dịch song song nhiều thư mục chương / `.zip` / `.cbz`, xuất từng chương hoặc gộp `_TAT-CA.txt`.

### C. `Xóa chữ` (`clean.html`)
Có ba cách xóa chữ:
- **LaMa (miễn phí, tự động)**: model [lama-manga](https://huggingface.co/ogkalu/lama-manga-onnx-dynamic) (Apache-2.0) chạy ngay trong trình duyệt, không cần key, ảnh không rời khỏi máy. Lần đầu tải khoảng 206 MB. Hợp với nền và tone đều, không suy luận được vật bị che hẳn. Tốc độ tùy máy, CPU yếu mất hàng chục giây mỗi khung. Ô `Tự bó sát nét chữ` thu vùng vẽ lại về đúng nét chữ và viền; tắt đi nếu còn sót chữ. Header COOP/COEP cho `/clean` trong `_headers` là để chạy đa luồng.
- **Gemini miễn phí (mặc định)**: app cắt khung và soạn prompt, bạn copy / dán qua [web Gemini](https://gemini.google.com/app) rồi dán ảnh kết quả về. Không cần API key, giới hạn theo hạn mức tạo ảnh của tài khoản Google.
- **Gemini API (tự động)**: cần key đã bật thanh toán vì model tạo ảnh không có bậc miễn phí. Giá tham khảo tháng 12/2026 khoảng 0,034 USD mỗi khung 1K, chưa gồm token suy luận.

`Tự tìm chữ` dùng model đọc ảnh thường nên key miễn phí vẫn chạy được; tô bằng cọ thì không cần key.

1. Nạp ảnh hoặc `.zip` / `.cbz`, bấm **`Tự tìm chữ`** hoặc tô bằng cọ. Tô trùm hết viền chữ.
2. Bấm **`Xóa chữ trang này`**. Chữ trên nền phẳng được tô tại máy; chữ đè lên tranh được cắt khung để Gemini hoặc LaMa vẽ lại. Ở chế độ Gemini miễn phí, làm theo các nút 1 → 2 → 3 của từng khung. App căn lệch, khớp tông rồi chỉ ghép phần bị chữ che.
3. Giữ **`Giữ để xem gốc`** để so sánh. Khung chưa đẹp thì tạo lại rồi dán đè, hoặc **`↻ Chạy lại`** ở chế độ API (giữ 5 kết quả gần nhất để chọn) hoặc **`Trả về gốc`**.
4. Tải `.png` từng trang hoặc `.zip` tất cả. Kết quả chỉ nằm trong tab đang mở, tải lại trang là mất.

---

## 3. API Backend (`functions/api/*`)

| Endpoint | Mô tả |
|---|---|
| `GET /api/search?q=&limit=` | Tìm kiếm nhanh bộ truyện từ AniList (kèm fallback Jikan). |
| `GET /api/series?id=` | Lấy thông tin tác phẩm và danh sách tên chuẩn / giới tính nhân vật chính chủ phục vụ Context. |
