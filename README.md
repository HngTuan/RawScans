# VisionBox (`rawscans.pages.dev`) — Dịch Manga AI & RawNews 24/24

Ứng dụng web chạy hoàn toàn trên **Cloudflare Pages + Pages Functions** (tên miền mặc định `https://rawscans.pages.dev`), kết hợp:
- **Dịch manga đa tab (`index.html`)**: giữ nguyên bảng màu đặc trưng VisionBox (`#14161c` than đen · `#1c1f28` panel · `#e2483d` đỏ son), hỗ trợ **tạo nhiều tab tương ứng từng chương**, sửa tên trực tiếp (`✎` hoặc nhấp đúp), xử lý ảnh bằng Gemini API đa luồng không nghẽn UI, xuất `.txt` / `.docx` / song ngữ.
- **RawNews (`rawnews.html` + `/api/*`)**: tích hợp & nâng cấp từ `TrackingNews`, cập nhật chương mới 24/24 từ các nhà xuất bản chính thức (GigaViewer RSS/Atom như Shonen Jump+, Sunday Webry, Tonari no Young Jump, Comic Days…) kết hợp **MangaDex** và **AniList**:
  - **Không có BXH**, banner trình chiếu truyện vừa cập nhật kèm số chương **tiếng Việt** (`Chương N mới nhất`).
  - **Danh sách chương từ Chương 1 đến mới nhất** cho từng bộ kèm **link trực tiếp đúng từng chương** (ưu tiên link chính thức từ NXB/GigaViewer/Naver/WEBTOON/MangaPlus → bản tiếng Việt → tiếng Anh → đa ngôn ngữ).
  - **Mục Tin tức (`📰 Tin tức`)**: tổng hợp tin phát hành, chuyển thể, truyện sắp ra mắt & vừa khởi đăng (tự động dịch tiếng Việt 24/24).
  - **Theo dõi (`🔖 Theo dõi`)**: lưu tủ truyện theo dõi, tự kiểm tra chương mới định kỳ, báo chuông + badge thanh điều hướng, đồng bộ đa thiết bị (`.json`, mã `VX1:` ngoại tuyến, hoặc mã 8 ký tự qua Cloudflare KV `VB_SYNC`).
  - **Đọc `.cbz` / `.zip` / Thư mục & Dịch Tab trực tiếp**: đọc hoặc gửi thẳng 1 chương sang tab mới ở trang Dịch manga.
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
2. **Tự động cập nhật 24/24 (`auto-update.yml`)**:
   - File `.github/workflows/auto-update.yml` đã gắn sẵn lịch mỗi **15 phút** (`*/15 * * * *`) gọi `https://rawscans.pages.dev/api/refresh` để làm nóng cache `/api/feed` và `/api/news` suốt 24/24, kèm 1 lịch lúc 03:00 UTC hàng ngày để đồng bộ từ điển & danh sách model mới nhất.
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

### B. `RawNews` (`rawnews.html`)
1. **Mới cập nhật**: xem banner slideshow các bộ vừa ra chương mới + 5 tin tức mới nhất + danh sách truyện mới cập nhật từ nhiều nguồn (lọc theo Manga/Manhwa/Manhua, tiến độ, sắp xếp, đổi kiểu xem Lưới / Gọn).
2. **Xem danh sách chương 1 → mới nhất**: bấm vào bất kỳ bộ truyện nào để mở ngăn chi tiết → phần **Danh sách chương** sẽ tự động tổng hợp từng chương từ **Chương 1 đến mới nhất** kèm link đúng chương (lọc nhanh theo số chương hoặc nhảy theo từng nhóm 100 chương, bấm `1 → Mới nhất` / `Mới nhất → 1` để đảo chiều).
3. **Tin tức (`📰 Tin tức`)**: lọc tin tức phát hành/chuyển thể, danh sách **Bộ truyện mới sắp ra mắt** (`NOT_YET_RELEASED`) và **Vừa khởi đăng**; có thể bấm **`+ Theo dõi`** ngay trên truyện sắp ra.
4. **Theo dõi (`🔖 Theo dõi`)**: bấm biểu tượng `🔖` trên bìa truyện để theo dõi; đặt chu kỳ tự kiểm tra 24/24 ở nút **`⚙ 24/24`** và đồng bộ sang máy khác ở nút **`⇄ Đồng bộ`**.
5. **Đọc CBZ & Dịch Tab (`📖 Đọc CBZ & Dịch Tab`)**: mở file `.cbz`/`.zip` để đọc ngay, dịch nhanh từng trang, hoặc bấm **`→ Sang Dịch manga`** để gửi nguyên chương vào một tab chương mới tại `index.html`.

### C. `Context` (`context.html`) & `Dịch hàng loạt` (`batch.html`)
- **Context**: nhập tên truyện → **`🔎 Tra cứu chính chủ`** để nạp dàn nhân vật + thông tin gốc (hoặc bấm `✨ Context` từ RawNews), rồi nạp thêm ảnh/zip để AI trích xuất hồ sơ ngữ cảnh 8 phần chuẩn xưng hô. Bật tự kích hoạt để dùng trực tiếp khi dịch ở Trang chính và Dịch hàng loạt.
- **Dịch hàng loạt**: nạp cả thư mục nhiều chương hoặc nhiều file `.cbz`/`.zip`, chọn chế độ xuất `.txt`/`.docx` và tải về gói `.zip` hoàn chỉnh.

---

## 4. API Backend (`/api/*`)

| Endpoint | Mô tả |
|---|---|
| `GET /api/feed?limit=100&offset=0&lang=` | Tổng hợp truyện mới cập nhật 24/24 (GigaViewer RSS + MangaDex + AniList), cache Edge 2 phút. |
| `GET /api/chapters?md=&al=&mal=&title=&raw=&latest=` | Tổng hợp danh sách chương `1 → mới nhất` kèm URL chính xác từng chương. |
| `GET /api/news` | Tin tức manga (MyAnimeList RSS) + truyện sắp ra & mới khởi đăng (AniList), tự dịch tiếng Việt. |
| `GET /api/refresh` | Làm nóng cache `/api/feed` và `/api/news` (được GitHub Actions gọi mỗi 15 phút). |
| `GET /api/search?q=&page=&country=&genre=&status=&sort=` | Tra cứu danh mục từ AniList (kèm fallback Jikan). |
| `GET /api/series?id=` | Chi tiết bộ truyện kèm danh sách nhân vật, liên kết NXB chính thức và chương mới nhất. |
| `POST /api/latest` | Kiểm tra chương mới nhất hàng loạt (tối đa 40 bộ/lần) qua MangaUpdates + MangaDex. |
| `GET/POST /api/sync` | Lưu/khôi phục JSON đồng bộ qua mã 8 ký tự (nếu gắn KV `VB_SYNC`). |
