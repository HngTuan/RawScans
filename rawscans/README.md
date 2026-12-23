# VisionBox (`rawscans.pages.dev`) — Dịch Manga AI & Chèn chữ tự động

Ứng dụng web chạy hoàn toàn trên **Cloudflare Pages + Pages Functions** (tên miền mặc định `https://rawscans.pages.dev`), kết hợp:
- **Dịch manga đa tab (`index.html`)**: giữ nguyên bảng màu đặc trưng VisionBox (`#14161c` than đen · `#1c1f28` panel · `#e2483d` đỏ son), hỗ trợ **tạo nhiều tab tương ứng từng chương**, sửa tên trực tiếp (`✎` hoặc nhấp đúp), xử lý ảnh bằng Gemini API đa luồng không nghẽn UI, xuất `.txt` / `.docx` / song ngữ.
- **Chèn chữ tự động (`typeset.html`)**: tự phát hiện bóng thoại, xoá chữ gốc, chèn bản dịch tiếng Việt vừa khít theo hình dạng bóng, xuất PNG/ZIP — chạy hoàn toàn trên trình duyệt (ý tưởng từ [lilyzono](https://github.com/lilyzono-world/lilyzono), Apache-2.0).
- **Context (`context.html`)**: quét ảnh song song đa luồng + đối chiếu nhân vật chính chủ AniList/Jikan để tạo hồ sơ ngữ cảnh 8 phần chuẩn xưng hô tiếng Việt.
- **Dịch hàng loạt (`batch.html`)**: nạp thư mục nhiều chương / `.cbz` / `.zip` để OCR và dịch song song theo số API key có sẵn.

---

## 1. Hướng dẫn Deploy lên `rawscans.pages.dev` (Cloudflare Pages)

### Cách 1 (Khuyên dùng): Kết nối GitHub trên Cloudflare Dashboard
> [!IMPORTANT]
> Phải tạo dự án ở mục **Pages**, **KHÔNG** tạo ở mục **Workers** (bên Workers không có ô *Build output directory* và sẽ báo lỗi `Missing entry-point` hoặc lỗi xác thực token `code: 10000` khi chạy `wrangler pages deploy`).

1. Đẩy toàn bộ mã nguồn dự án (giải nén từ file `.zip`) lên repo GitHub của bạn (VD: `HngTuan/translation` hoặc tạo repo mới).
2. Vào **Cloudflare Dashboard → Compute (Workers) → Workers & Pages → Create application**.
3. Chọn **Looking to deploy Pages? Get started** (hoặc chuyển sang tab **Pages** → **Connect to Git** / **Import an existing Git repository**).
4. Chọn đúng repo GitHub và điền chính xác thông số sau:
   - **Project name**: `rawscans` *(sẽ nhận tên miền `https://rawscans.pages.dev`)*
   - **Production branch**: `main`
   - **Framework preset**: `None`
   - **Build command**: `npm run build`
   - **Build output directory**: `public`
5. Bấm **Save and Deploy**. Cloudflare sẽ tự chạy `npm run build` (sinh `public/assets/rn-lang.js` + đóng dấu phiên bản Service Worker `public/sw.js`) và tự nhận toàn bộ Cloudflare Pages Functions trong thư mục `functions/api/*`.

### Cách 2: Deploy trực tiếp từ máy cá nhân bằng Wrangler CLI
Không cần cấp API token thủ công nếu đăng nhập bằng trình duyệt qua `wrangler login`:
```bash
npm install
npx wrangler login
npx wrangler pages project create rawscans --production-branch=main
npm run build
npx wrangler pages deploy public --project-name=rawscans
```
*(hoặc chạy gọn `npm run deploy` sau lần đầu tạo project).*

### Chạy thử trên máy cá nhân (Local Dev)
```bash
npm install
npm run dev
# Mở trình duyệt tại http://localhost:8788
```

---

## 2. Cấu hình Tuỳ chọn (KV Đồng bộ & Làm nóng cache 24/24)

1. **Bật mã đồng bộ 8 ký tự giữa nhiều thiết bị (`VB_SYNC`)**:
   ```bash
   npx wrangler kv namespace create VB_SYNC
   ```
   Copy `id` vào `wrangler.toml` (bỏ comment ở 3 dòng `[[kv_namespaces]]`) hoặc vào **Cloudflare Dashboard → Pages (`rawscans`) → Settings → Bindings → Add → KV Namespace** với Variable name là `VB_SYNC`.
   - File `.github/workflows/auto-update.yml` tự build & deploy khi push lên `main` (và đồng bộ từ điển mỗi ngày 03:00 UTC).

   - Nếu deploy bằng GitHub Actions, thêm 2 secrets trong **GitHub Repo → Settings → Secrets and variables → Actions**:
     - `CLOUDFLARE_ACCOUNT_ID`
     - `CLOUDFLARE_API_TOKEN` *(tạo token bằng template **Edit Cloudflare Workers** rồi bổ sung quyền **Account → Cloudflare Pages → Edit** để tránh lỗi `code: 10000`)*.

---

## 3. Hướng dẫn Sử dụng Nhanh

### A. Trang chính — `Dịch manga` (`index.html`)
1. Bấm **`⚙ Nâng cao`** để dán **1 hoặc nhiều Gemini API Key** (mỗi dòng 1 key). Có bao nhiêu key, hệ thống sẽ chạy song song bấy nhiêu luồng để rút ngắn tối đa thời gian OCR & dịch.
2. Ở thanh **Tab chương** ngay phía trên vùng thả ảnh:
   - Bấm **`+ Thêm tab`** để mở chương mới (tối đa 30 tab, mỗi tab giữ ảnh/OCR/bản dịch độc lập).
   - Nhấp đúp vào tên tab hoặc bấm biểu tượng **`✎`** (hoặc phím `F2`) để đổi tên chương (tên chương sẽ tự đồng bộ xuống thanh xuất `.txt` / `.docx`).
   - Bấm **`×`** hoặc chuột giữa để đóng tab.
3. Kéo thả ảnh, file `.cbz`, `.zip` vào khung → chọn **`OCR + Translate all`**.
4. Chuyển giao diện **Sáng / Tối** bằng nút mặt trăng/mặt trời ở góc phải App Bar (trạng thái được lưu ngay trước khi vẽ trang nên không bị nháy về tối khi chuyển trang).

### B. `Chèn chữ` (`typeset.html`)
1. **`+ Mở ảnh`** (hoặc kéo thả nhiều ảnh trang manga).
2. **`✨ Tự động phát hiện & xoá chữ`**: tìm các bóng thoại trắng, xoá chữ gốc bằng màu giấy của bóng. Có nút **`Tất cả trang`**.
3. Dán bản dịch vào ô bên phải (mỗi dòng = 1 khung, theo thứ tự đọc; số thứ tự đầu dòng tự bị bỏ) → **`Chèn vào khung`**. Chọn thứ tự đọc *phải → trái* (manga) hoặc *trái → phải*.
4. Chỉnh tay: bấm khung để sửa chữ/cỡ/màu/viền, kéo để di chuyển, kéo ô vuông góc dưới-phải để đổi kích thước, **kéo trên vùng trống** để vẽ khung mới (khung thủ công tự lấy màu giấy ở viền để xoá chữ), phím `Delete` để xoá khung.
5. **`Tải PNG`** (trang hiện tại) hoặc **`Tải ZIP`** (tất cả trang).

Cải tiến so với lilyzono: bố cục chữ theo *độ rộng thực tế của bóng tại từng dòng* + nhị phân tìm cỡ chữ lớn nhất vừa khít + căn giữa dọc 2 lượt; không cần WASM/ONNX nên nhẹ, chạy tức thì trên Cloudflare Pages tĩnh.

### C. `Context` (`context.html`) & `Dịch hàng loạt` (`batch.html`)
- **Context (Hồ sơ Ngữ cảnh 8 phần chuyên sâu v4)**:
  - Nhập tên truyện → **`🔎 Tra cứu chính chủ`** để nạp dàn nhân vật + thông tin gốc, kết hợp quét ảnh/zip đa luồng (trích xuất 7 khối hình ảnh × chữ gốc, hợp nhất đa tầng không mất nhân vật phụ, xuất hồ sơ 8 phần chi tiết tới từng mặt chữ gốc, nhận dạng ngoại hình, ma trận xưng hô 2 chiều `A → B` / `B → A` và vân tay khẩu khí).
  - Khi bấm **`📄 Chọn file nền`** (hoặc nạp file ngữ cảnh ở Trang chính / Batch), file sẽ **tự động lưu và hiện ngay trong danh sách chọn** (`#c-lib`) để chọn làm nền cộng dồn, xem thẻ 8 phần (`👁 Xem ở mục 5`) hoặc đặt làm ngữ cảnh hiện hành ngay lập tức.
- **Dịch hàng loạt**: nạp cả thư mục nhiều chương hoặc nhiều file `.cbz`/`.zip`; mỗi bóng thoại/khung dẫn xuất đúng **1 dòng dịch + 1 dòng `*raw` trên cùng một hàng**; cơ chế timeout chống treo tự động đóng sổ và báo hoàn thành rõ ràng cho từng chương và toàn đợt chạy.

---

## 4. API Backend (`/api/*`)

| Endpoint | Mô tả |
|---|---|
| `GET /api/search?q=&page=&country=&genre=&status=&sort=` | Tra cứu danh mục từ AniList (kèm fallback Jikan). |
| `GET /api/series?id=` | Chi tiết bộ truyện kèm danh sách nhân vật, liên kết NXB chính thức và chương mới nhất. |
| `POST /api/latest` | Kiểm tra chương mới nhất hàng loạt (tối đa 40 bộ/lần) qua MangaUpdates + MangaDex. |
| `GET/POST /api/sync` | Lưu/khôi phục JSON đồng bộ qua mã 8 ký tự (nếu gắn KV `VB_SYNC`). |
