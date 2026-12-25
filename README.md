# VisionBox (`rawscans.pages.dev`) — Dịch Manga, Hiệu đính AI & Context 8 phần

Ứng dụng web chạy hoàn toàn trên **Cloudflare Pages + Pages Functions** (tên miền mặc định `https://rawscans.pages.dev`), gồm 4 phân hệ thống nhất:
- **Dịch manga đa tab (`index.html`)**: giữ nguyên bảng màu đặc trưng VisionBox (`#14161c` than đen · `#1c1f28` panel · `#e2483d` đỏ son) kèm hiệu ứng chuyển đổi giao diện Sáng/Tối lan tròn mượt mà, hỗ trợ **nhiều tab tương ứng từng chương**, khung ảnh cố định không sinh thanh trượt dọc, xử lý Gemini API đa luồng không nghẽn UI, xuất `.txt` / `.docx` / song ngữ (`*raw` trên cùng 1 hàng).
- **Hiệu đính (`proofread.html`)**: chuẩn hóa bản dịch, đại từ xưng hô 2 chiều và tên riêng/thuật ngữ theo mô hình mô-đun tách rời từng bước (`vx-proof-parser.js` · `vx-proof-engine.js` · `vx-proof-ui.js`):
  - **Nạp trước Ngữ cảnh / Series Bible**: đồng bộ trực tiếp từ Kho Context 8 phần của VisionBox, nạp file `.txt`/`.md`/`.docx`/`.json`, tra cứu nhân vật chính chủ AniList/Jikan hoặc chạy pha AI phân tích Series Bible độc lập.
  - **Chạy hàng loạt đa chương linh hoạt**: tùy chỉnh **Số chap thực hiện** mỗi đợt (`1, 2, 3, 5…` hoặc `Tất cả`) và khoảng chương (`Từ chap` → `Đến chap`), hỗ trợ cả **Gemini Multi-Key Pool** lẫn **OpenAI-Compatible API**.
  - **Tab chương & Xem trước 3 cột chuẩn `Dịch manga`**: output tự động tạo các **Tab chương (`.ctabs`)**; mỗi trang hiển thị đối chiếu 3 cột (**Trái**: Ảnh Raw trong khung cố định kéo giãn `160–680px` · **Giữa**: Bản dịch nạp vào · **Phải**: Bản AI hiệu đính có gắn nhãn lý do sửa, nút hoàn tác 1 chạm và `Edit mode` sửa tay trước khi xuất `.txt` / `.docx` / `.zip`).
- **Context (`context.html`)**: quét ảnh song song đa luồng + đối chiếu nhân vật chính chủ AniList/Jikan để dựng hồ sơ ngữ cảnh 8 phần chuẩn xưng hô tiếng Việt.
- **Dịch hàng loạt (`batch.html`)**: nạp thư mục nhiều chương / `.cbz` / `.zip` để OCR và dịch song song theo số API key có sẵn, tích hợp cơ chế timeout chống treo.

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

### B. `Hiệu đính` (`proofread.html`)
1. **Bước 1 — Nạp dữ liệu & Ghép chương Raw**:
   - Nạp nhiều file bản dịch (`.txt`, `.docx`) hoặc 1 file gộp nhiều chương (`_TAT-CA.txt`) — hệ thống tự tách thành từng chương riêng.
   - Nạp thư mục ảnh Raw hoặc `.zip` / `.cbz` để hệ thống tự động ghép cặp chương ↔ thư mục Raw theo số chương (khớp thông minh 4 tầng kể cả khi lệch đuôi `.jpg`/`.png`/`.webp`).
2. **Bước 2 — Nạp trước Ngữ cảnh & Series Bible (chạy độc lập)**:
   - Chọn trực tiếp hồ sơ từ **Kho Context** (`⚡ Ngữ cảnh hiện hành` hoặc các hồ sơ 8 phần đã lưu), hoặc nạp file `.txt`/`.docx`/`.json` từ máy.
   - Tùy chọn bấm **`🔎 Tra cứu chính chủ`** hoặc **`🔍 Pha A: AI Phân tích chương đã nạp & Tạo/Bổ sung Series Bible`** để AI quét thoại tạo bảng xưng hô 2 chiều, sau đó chỉnh sửa tay trước khi hiệu đính.
3. **Bước 3 — Chạy Hiệu đính & Xem trước 3 cột**:
   - Chọn nguồn AI (**Gemini Multi-Key Pool** hoặc **OpenAI-Compatible API**).
   - Điền **`Số chap thực hiện`** (VD: `1`, `2`, `3`, `5` hoặc `0 = Tất cả`) và bấm **`🚀 Pha B2: Chạy hàng loạt`** (hoặc **`✨ Pha B1: Hiệu đính Tab đang mở`**).
   - Chuyển đổi giữa các **Tab chương** ở vùng kết quả, kiểm tra khung **3 cột** (Ảnh Raw · Bản dịch nạp vào · Bản AI hiệu đính), bấm `↩ Giữ bản gốc` hoặc bật `Edit mode` / nhấp đúp để sửa trực tiếp từng dòng, rồi xuất **`.txt`**, **`.docx`** hoặc **`📦 Tải tất cả (.ZIP)`**.

### C. `Context` (`context.html`) & `Dịch hàng loạt` (`batch.html`)
- **Context**: dựng hồ sơ ngữ cảnh 8 phần chuyên sâu từ ảnh chương truyện + dữ liệu nhân vật chính chủ; mọi hồ sơ tạo hoặc nạp tại đây đều dùng chung tức thì cho cả `Dịch manga`, `Hiệu đính` và `Dịch hàng loạt`.
- **Dịch hàng loạt**: OCR + dịch song song nhiều thư mục chương / `.zip` / `.cbz`, xuất từng chương hoặc gộp `_TAT-CA.txt` tương thích 100% để đưa thẳng sang tab **Hiệu đính**.

---

## 3. API Backend (`functions/api/*`)

| Endpoint | Mô tả |
|---|---|
| `GET /api/search?q=&limit=` | Tìm kiếm nhanh bộ truyện từ AniList (kèm fallback Jikan). |
| `GET /api/series?id=` | Lấy thông tin tác phẩm và danh sách tên chuẩn / giới tính nhân vật chính chủ phục vụ Context & Hiệu đính. |
