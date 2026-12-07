/**
 * OMR Scanner Pilihan Ganda - 100% Client-Side Pure Canvas Edition
 * Tanpa AI & Tanpa API Key — HTML5 Canvas OMR + Template LJK Generator + IndexedDB
 */

const TOTAL_STUDENTS = 40;
const STORAGE_KEY_DATA = 'omr_ljk_scanner_data_v3';

// State Utama Aplikasi
let appState = {
  config: {
    tingkatKelas: 'Kelas X',
    programKeahlian: 'Pengembangan Perangkat Lunak dan Gim (PPLG)',
    jenisAsesmen: 'ASTS Ganjil',
    mataPelajaran: '',
    kelasRombel: '',
    jumlahSoal: 20,
    fillThreshold: 0.36,
  },
  students: [],
};

let isBatchProcessing = false;

// Helper DOM & Ikon
const $ = (id) => document.getElementById(id);
function refreshIcons(root = document) {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons({ root });
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==========================================
// 0. INDEXEDDB UNTUK PENYIMPANAN 40 FOTO LJK
// ==========================================
const ImageDB = {
  dbName: 'PureOMRLjkImagesDB',
  storeName: 'images',
  db: null,

  init() {
    return new Promise((resolve) => {
      if (!window.indexedDB) {
        resolve(null);
        return;
      }
      const request = indexedDB.open(this.dbName, 1);
      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName);
        }
      };
      request.onsuccess = (e) => {
        this.db = e.target.result;
        resolve(this.db);
      };
      request.onerror = () => resolve(null);
    });
  },

  saveImage(studentId, dataUrl) {
    return new Promise((resolve) => {
      if (!this.db) return resolve(false);
      try {
        const tx = this.db.transaction(this.storeName, 'readwrite');
        tx.objectStore(this.storeName).put(dataUrl, `student_${studentId}`);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  },

  getImage(studentId) {
    return new Promise((resolve) => {
      if (!this.db) return resolve(null);
      try {
        const tx = this.db.transaction(this.storeName, 'readonly');
        const req = tx.objectStore(this.storeName).get(`student_${studentId}`);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  clearAll() {
    return new Promise((resolve) => {
      if (!this.db) return resolve();
      try {
        const tx = this.db.transaction(this.storeName, 'readwrite');
        tx.objectStore(this.storeName).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  },
};

function createDefaultStudents() {
  return Array.from({ length: TOTAL_STUDENTS }, (_, idx) => ({
    id: idx + 1,
    name: '',
    imageDataUrl: null,
    debugOverlayUrl: null,
    hasImage: false,
    status: 'empty', // 'empty' | 'uploaded' | 'processing' | 'done' | 'check'
    answers: [],
  }));
}

// ==========================================
// 1. MESIN OMR MURNI HTML5 CANVAS (OFFLINE)
// ==========================================
const PureCanvasOMR = {
  async scanSheet(base64DataUrl, questionCount = 20, options = {}) {
    const config = {
      sampleWidth: 800,
      fillThreshold: Number(appState.config.fillThreshold) || 0.36,
      doubleMarkTolerance: 0.12,
      optionsList: ['A', 'B', 'C', 'D', 'E'],
      ...options,
    };

    const img = await this._loadImage(base64DataUrl);

    const scale = config.sampleWidth / img.width;
    const width = config.sampleWidth;
    const height = Math.round(img.height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const binary = this._binarizeAdaptive(imageData);
    const anchors = this._findCornerAnchors(binary, width, height);

    // Gambar bingkai & 4 titik jangkar pada canvas overlay untuk pengecekan visual
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(59, 130, 246, 0.85)';
    ctx.beginPath();
    ctx.moveTo(anchors.tl.x, anchors.tl.y);
    ctx.lineTo(anchors.tr.x, anchors.tr.y);
    ctx.lineTo(anchors.br.x, anchors.br.y);
    ctx.lineTo(anchors.bl.x, anchors.bl.y);
    ctx.closePath();
    ctx.stroke();

    Object.values(anchors).forEach((pt) => {
      ctx.fillStyle = '#2563eb';
      ctx.fillRect(pt.x - 6, pt.y - 6, 12, 12);
    });

    const rowsPerCol = 10;
    const numCols = Math.ceil(questionCount / rowsPerCol);
    const answers = [];

    for (let q = 0; q < questionCount; q++) {
      const colIdx = Math.floor(q / rowsPerCol);
      const rowIdx = q % rowsPerCol;

      const colWidthNorm = 0.84 / numCols;
      const colStartU = 0.08 + colIdx * colWidthNorm;
      const vNorm = 0.12 + (rowIdx / (rowsPerCol - 1 || 1)) * 0.78;
      const sampleRadius = Math.max(4, Math.round((width * colWidthNorm) / 18));

      const scores = config.optionsList.map((opt, optIdx) => {
        const uNorm = colStartU + colWidthNorm * (0.30 + (optIdx / 4) * 0.58);
        const pt = this._bilinearInterpolate(anchors, uNorm, vNorm);
        const darkness = this._measureCircleDarkness(binary, width, height, pt.x, pt.y, sampleRadius);
        return { opt, darkness, pt };
      });

      const sorted = [...scores].sort((a, b) => b.darkness - a.darkness);
      const top = sorted[0];
      const second = sorted[1];

      let chosen = '-';
      if (top.darkness < config.fillThreshold) {
        chosen = '-';
      } else if (
        second &&
        second.darkness >= config.fillThreshold &&
        top.darkness - second.darkness < config.doubleMarkTolerance
      ) {
        chosen = '?';
      } else {
        chosen = top.opt;
      }

      answers.push(chosen);

      scores.forEach((s) => {
        ctx.beginPath();
        ctx.arc(s.pt.x, s.pt.y, sampleRadius, 0, Math.PI * 2);
        if (chosen === s.opt) {
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 2.5;
        } else if (chosen === '?' && s.darkness >= config.fillThreshold) {
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2;
        } else {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
          ctx.lineWidth = 1;
        }
        ctx.stroke();
      });
    }

    const debugOverlayUrl = canvas.toDataURL('image/jpeg', 0.8);
    return { answers, debugOverlayUrl };
  },

  _loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Gagal memuat gambar ke kanvas OMR.'));
      img.src = src;
    });
  },

  _binarizeAdaptive(imageData) {
    const { data, width, height } = imageData;
    const total = width * height;
    const gray = new Uint8Array(total);
    let sum = 0;

    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const lum = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
      gray[i] = lum;
      sum += lum;
    }

    const mean = sum / total;
    const threshold = Math.min(165, Math.max(75, mean * 0.72));

    const binary = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      binary[i] = gray[i] < threshold ? 1 : 0;
    }
    return binary;
  },

  _findCornerAnchors(binary, width, height) {
    const searchW = Math.round(width * 0.22);
    const searchH = Math.round(height * 0.22);

    const tl = this._findDarkestBlock(binary, width, height, 0, 0, searchW, searchH) || {
      x: width * 0.06,
      y: height * 0.06,
    };
    const tr = this._findDarkestBlock(binary, width, height, width - searchW, 0, width, searchH) || {
      x: width * 0.94,
      y: height * 0.06,
    };
    const bl = this._findDarkestBlock(binary, width, height, 0, height - searchH, searchW, height) || {
      x: width * 0.06,
      y: height * 0.94,
    };
    const br = this._findDarkestBlock(
      binary,
      width,
      height,
      width - searchW,
      height - searchH,
      width,
      height
    ) || {
      x: width * 0.94,
      y: height * 0.94,
    };

    return { tl, tr, bl, br };
  },

  _findDarkestBlock(binary, imgW, imgH, x0, y0, x1, y1) {
    const boxSize = Math.max(12, Math.round(imgW * 0.025));
    const step = 3;
    let bestScore = 0;
    let bestCenter = null;

    const minX = Math.max(Math.round(imgW * 0.02), x0);
    const minY = Math.max(Math.round(imgH * 0.02), y0);
    const maxX = Math.min(Math.round(imgW * 0.98) - boxSize, x1 - boxSize);
    const maxY = Math.min(Math.round(imgH * 0.98) - boxSize, y1 - boxSize);

    for (let y = minY; y <= maxY; y += step) {
      for (let x = minX; x <= maxX; x += step) {
        let darkCount = 0;
        for (let dy = 0; dy < boxSize; dy++) {
          const rowOffset = (y + dy) * imgW;
          for (let dx = 0; dx < boxSize; dx++) {
            darkCount += binary[rowOffset + (x + dx)];
          }
        }
        const ratio = darkCount / (boxSize * boxSize);
        if (ratio > bestScore) {
          bestScore = ratio;
          bestCenter = { x: x + boxSize / 2, y: y + boxSize / 2 };
        }
      }
    }

    return bestScore >= 0.65 ? bestCenter : null;
  },

  _bilinearInterpolate({ tl, tr, bl, br }, u, v) {
    const topX = tl.x + (tr.x - tl.x) * u;
    const topY = tl.y + (tr.y - tl.y) * u;
    const botX = bl.x + (br.x - bl.x) * u;
    const botY = bl.y + (br.y - bl.y) * u;

    return {
      x: Math.round(topX + (botX - topX) * v),
      y: Math.round(topY + (botY - topY) * v),
    };
  },

  _measureCircleDarkness(binary, width, height, cx, cy, radius) {
    let dark = 0;
    let total = 0;
    const r2 = radius * radius;

    const minY = Math.max(0, cy - radius);
    const maxY = Math.min(height - 1, cy + radius);
    const minX = Math.max(0, cx - radius);
    const maxX = Math.min(width - 1, cx + radius);

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= r2) {
          total++;
          dark += binary[y * width + x];
        }
      }
    }

    return total > 0 ? dark / total : 0;
  },
};

// ==========================================
// 2. PERSISTENCE (LOCALSTORAGE + INDEXEDDB)
// ==========================================
async function loadState() {
  await ImageDB.init();

  const raw = localStorage.getItem(STORAGE_KEY_DATA);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.config) {
        appState.config = { ...appState.config, ...parsed.config };
      }
      if (Array.isArray(parsed.students) && parsed.students.length === TOTAL_STUDENTS) {
        appState.students = parsed.students.map((s, idx) => ({
          id: s.id || idx + 1,
          name: s.name || '',
          imageDataUrl: null,
          debugOverlayUrl: null,
          hasImage: Boolean(s.hasImage),
          status: s.status === 'processing' ? 'uploaded' : s.status || 'empty',
          answers: Array.isArray(s.answers) ? s.answers : [],
        }));
      } else {
        appState.students = createDefaultStudents();
      }
    } catch (e) {
      console.error('Gagal memuat state:', e);
      appState.students = createDefaultStudents();
    }
  } else {
    appState.students = createDefaultStudents();
  }

  await Promise.all(
    appState.students.map(async (student) => {
      if (student.hasImage) {
        const imgData = await ImageDB.getImage(student.id);
        if (imgData) {
          student.imageDataUrl = imgData;
        } else {
          student.hasImage = false;
        }
      }
    })
  );
}

function saveState() {
  try {
    const lightweightState = {
      config: appState.config,
      students: appState.students.map((s) => ({
        id: s.id,
        name: s.name,
        hasImage: Boolean(s.imageDataUrl),
        status: s.status === 'processing' ? 'uploaded' : s.status,
        answers: s.answers,
      })),
    };
    localStorage.setItem(STORAGE_KEY_DATA, JSON.stringify(lightweightState));
  } catch (e) {
    console.warn('Gagal menyimpan ke localStorage:', e);
    showToast('Peringatan: Penyimpanan browser penuh. Segera salin/unduh rekap.', 'warning');
  }
}

// ==========================================
// 3. KOMPRESI GAMBAR CLIENT-SIDE (CANVAS)
// ==========================================
function compressImage(file, maxWidth = 1280, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(compressedDataUrl);
      };
      img.onerror = () => reject(new Error('Gagal memuat gambar untuk kompresi.'));
      img.src = event.target.result;
    };
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(file);
  });
}

// ==========================================
// 4. PEMROSESAN OMR PER SISWA & BATCH
// ==========================================
function evaluateStudentStatus(student) {
  if (!student.imageDataUrl) return 'empty';
  if (!student.answers || student.answers.length === 0) return 'uploaded';

  const count = Number(appState.config.jumlahSoal) || 20;
  const slice = student.answers.slice(0, count);
  if (slice.length < count) return 'check';

  const needsReview = slice.some((ans) => ans === '?' || ans === '-' || ans === '');
  return needsReview ? 'check' : 'done';
}

async function processSingleStudent(studentIndex) {
  const student = appState.students[studentIndex];
  if (!student || !student.imageDataUrl) return;

  student.status = 'processing';
  renderStudentCard(studentIndex);

  try {
    const qCount = Number(appState.config.jumlahSoal) || 20;
    const { answers, debugOverlayUrl } = await PureCanvasOMR.scanSheet(student.imageDataUrl, qCount);
    student.answers = answers;
    student.debugOverlayUrl = debugOverlayUrl;
    student.status = evaluateStudentStatus(student);
    saveState();
    renderStudentCard(studentIndex);
    renderMatrixTable();
  } catch (err) {
    console.error(`Error Siswa ${student.id}:`, err);
    student.status = 'uploaded';
    renderStudentCard(studentIndex);
    showToast(`Gagal memindai LJK Siswa ${student.id}: ${err.message}`, 'error');
    throw err;
  }
}

async function processAllUploadedStudents() {
  if (isBatchProcessing) return;

  const queue = appState.students
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => s.imageDataUrl)
    .map(({ idx }) => idx);

  if (queue.length === 0) {
    showToast('Belum ada foto lembar jawaban yang diupload.', 'warning');
    return;
  }

  isBatchProcessing = true;
  const processAllBtn = $('processAllBtn');
  const progressContainer = $('batchProgressContainer');
  const progressBar = $('batchProgressBar');
  const progressLabel = $('batchProgressLabel');
  const progressCount = $('batchProgressCount');

  if (processAllBtn) processAllBtn.disabled = true;
  progressContainer?.classList.remove('hidden');

  let completed = 0;
  const total = queue.length;

  for (let i = 0; i < total; i++) {
    const studentIdx = queue[i];
    const student = appState.students[studentIdx];
    const displayName = student.name ? `Siswa ${student.id} (${student.name})` : `Siswa ${student.id}`;

    if (progressLabel) progressLabel.textContent = `Memindai OMR ${displayName}...`;
    if (progressCount) progressCount.textContent = `${completed} / ${total}`;
    if (progressBar) progressBar.style.width = `${Math.round((completed / total) * 100)}%`;

    try {
      await processSingleStudent(studentIdx);
    } catch {
      // Lanjut ke siswa berikutnya
    }

    completed++;
    if (progressCount) progressCount.textContent = `${completed} / ${total}`;
    if (progressBar) progressBar.style.width = `${Math.round((completed / total) * 100)}%`;

    await new Promise((res) => setTimeout(res, 30));
  }

  isBatchProcessing = false;
  if (processAllBtn) processAllBtn.disabled = false;
  if (progressLabel) progressLabel.textContent = 'Pemindaian OMR selesai!';
  showToast(`Selesai memindai ${completed} lembar jawaban siswa.`, 'success');

  setTimeout(() => {
    progressContainer?.classList.add('hidden');
  }, 2500);
}

// ==========================================
// 5. RENDER UI: KARTU SISWA & TABEL MATRIKS
// ==========================================
function getStatusBadgeHtml(status) {
  switch (status) {
    case 'processing':
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-100 text-indigo-700 animate-pulse">
                <i data-lucide="loader-2" class="w-3 h-3 animate-spin"></i> Memindai...
              </span>`;
    case 'done':
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-700">
                <i data-lucide="check-circle-2" class="w-3 h-3"></i> Selesai
              </span>`;
    case 'check':
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800">
                <i data-lucide="alert-triangle" class="w-3 h-3"></i> Perlu Cek
              </span>`;
    case 'uploaded':
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-100 text-sky-700">
                <i data-lucide="image" class="w-3 h-3"></i> Siap Scan
              </span>`;
    default:
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-500">
                Belum Upload
              </span>`;
  }
}

function renderStudentGrid() {
  const grid = $('studentGrid');
  if (!grid) return;
  grid.innerHTML = '';
  appState.students.forEach((_, idx) => {
    const cardWrapper = document.createElement('div');
    cardWrapper.id = `student-card-${idx}`;
    grid.appendChild(cardWrapper);
    renderStudentCard(idx);
  });
  refreshIcons(grid);
}

function renderStudentCard(index) {
  const wrapper = $(`student-card-${index}`);
  if (!wrapper) return;

  const student = appState.students[index];
  const currentStatus = student.status === 'processing' ? 'processing' : evaluateStudentStatus(student);
  student.status = currentStatus;

  const borderClass =
    currentStatus === 'done'
      ? 'border-emerald-300 bg-emerald-50/20'
      : currentStatus === 'check'
      ? 'border-amber-300 bg-amber-50/30'
      : currentStatus === 'processing'
      ? 'border-indigo-400 bg-indigo-50/30'
      : 'border-slate-200 bg-white';

  const safeName = student.name ? escapeHtml(student.name) : '';

  wrapper.innerHTML = `
    <div class="rounded-lg border ${borderClass} p-3 flex flex-col justify-between h-full transition shadow-2xs">
      <div>
        <div class="flex items-center justify-between gap-1 mb-1.5">
          <span class="text-xs font-bold text-slate-800">Siswa ${student.id}</span>
          ${getStatusBadgeHtml(currentStatus)}
        </div>
        <p class="text-xs text-slate-600 truncate mb-2.5 min-h-[16px]" title="${safeName || 'Tanpa Nama'}">
          ${safeName || '<span class="italic text-slate-400">Nama belum diisi</span>'}
        </p>
      </div>

      <div class="flex items-center gap-2.5 mt-auto pt-2 border-t border-slate-100">
        <div class="w-12 h-12 rounded-md border border-slate-200 bg-slate-100 flex-shrink-0 overflow-hidden flex items-center justify-center relative group">
          ${
            student.imageDataUrl
              ? `<img src="${student.imageDataUrl}" alt="LJK Siswa ${student.id}" class="w-full h-full object-cover cursor-zoom-in" onclick="openZoomModal(${index})" />
                 <button type="button" onclick="openZoomModal(${index})" title="Perbesar & Cek Titik OMR" class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition cursor-pointer">
                   <i data-lucide="zoom-in" class="w-4 h-4"></i>
                 </button>`
              : `<i data-lucide="file-image" class="w-5 h-5 text-slate-300"></i>`
          }
        </div>

        <div class="flex-1 flex flex-col gap-1.5">
          <label class="cursor-pointer inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-slate-800 text-white hover:bg-slate-700 transition text-center">
            <i data-lucide="camera" class="w-3.5 h-3.5"></i>
            <span>${student.imageDataUrl ? 'Ganti Foto' : 'Upload / Foto'}</span>
            <input type="file" accept="image/*" class="hidden" onchange="handleImageUpload(event, ${index})" />
          </label>

          ${
            student.imageDataUrl
              ? `<button
                  type="button"
                  onclick="processSingleStudent(${index})"
                  ${currentStatus === 'processing' ? 'disabled' : ''}
                  class="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 disabled:opacity-50 transition cursor-pointer"
                >
                  <i data-lucide="scan-line" class="w-3 h-3"></i>
                  <span>${student.answers.length > 0 ? 'Scan Ulang' : 'Scan OMR'}</span>
                </button>`
              : ''
          }
        </div>
      </div>
    </div>
  `;

  refreshIcons(wrapper);
}

function renderMatrixTable() {
  const table = $('matrixTable');
  if (!table) return;
  const qCount = Number(appState.config.jumlahSoal) || 20;

  let theadHtml = `<thead><tr class="text-slate-700 font-semibold border-b border-slate-300">
    <th class="px-3 py-2.5 min-w-[180px] bg-slate-100 border-r border-slate-300 text-left">No &amp; Nama Siswa</th>`;

  for (let q = 1; q <= qCount; q++) {
    theadHtml += `<th class="px-1.5 py-2.5 text-center min-w-[36px] border-r border-slate-200">${q}</th>`;
  }
  theadHtml += `</tr></thead>`;

  let tbodyHtml = `<tbody class="divide-y divide-slate-200">`;
  appState.students.forEach((student, sIdx) => {
    const labelName = student.name ? `${student.id}. ${escapeHtml(student.name)}` : `Siswa ${student.id}`;
    tbodyHtml += `<tr class="hover:bg-slate-50/80">
      <td class="px-3 py-1.5 font-medium text-slate-700 bg-white border-r border-slate-300 truncate max-w-[200px]" title="${labelName}">
        ${labelName}
      </td>`;

    for (let q = 0; q < qCount; q++) {
      const val = student.answers[q] || '';
      let cellClass = 'cell-valid';
      if (val === '?') cellClass = 'cell-warning';
      else if (val === '-') cellClass = 'cell-empty';

      tbodyHtml += `
        <td class="p-0 border-r border-slate-200 ${cellClass}" id="td-cell-${sIdx}-${q}">
          <input
            type="text"
            maxlength="1"
            value="${escapeHtml(val)}"
            aria-label="Siswa ${student.id} Soal ${q + 1}"
            onfocus="this.select()"
            oninput="handleCellEdit(this, ${sIdx}, ${q})"
            class="answer-cell-input w-full text-center uppercase bg-transparent focus:outline-none focus:ring-2 focus:ring-indigo-500 py-1.5 text-xs font-semibold"
          />
        </td>`;
    }
    tbodyHtml += `</tr>`;
  });
  tbodyHtml += `</tbody>`;

  table.innerHTML = theadHtml + tbodyHtml;
}

// ==========================================
// 6. EVENT HANDLERS (UPLOAD, BULK, EDIT, PRINT LJK)
// ==========================================
window.handleImageUpload = async function (event, studentIndex) {
  const file = event.target.files?.[0];
  if (!file) return;

  try {
    const compressedDataUrl = await compressImage(file, 1280, 0.85);
    const student = appState.students[studentIndex];
    student.imageDataUrl = compressedDataUrl;
    student.debugOverlayUrl = null;
    student.hasImage = true;
    student.status = 'uploaded';

    await ImageDB.saveImage(student.id, compressedDataUrl);
    saveState();

    await processSingleStudent(studentIndex);
    showToast(`Foto Siswa ${student.id} berhasil dipindai OMR.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    event.target.value = '';
  }
};

async function handleBulkImageUpload(event) {
  const files = Array.from(event.target.files || []);
  if (files.length === 0) return;

  // Urutkan file berdasarkan nama agar urutan foto sesuai absen
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  const limit = Math.min(files.length, TOTAL_STUDENTS);
  showToast(`Memuat ${limit} foto ke slot Siswa 1 s.d. ${limit}...`, 'info');

  for (let i = 0; i < limit; i++) {
    try {
      const compressedDataUrl = await compressImage(files[i], 1280, 0.85);
      const student = appState.students[i];
      student.imageDataUrl = compressedDataUrl;
      student.debugOverlayUrl = null;
      student.hasImage = true;
      student.status = 'uploaded';
      await ImageDB.saveImage(student.id, compressedDataUrl);
      renderStudentCard(i);
    } catch (err) {
      console.error(`Gagal upload file ke-${i + 1}:`, err);
    }
  }

  saveState();
  event.target.value = '';
  await processAllUploadedStudents();
}

window.handleCellEdit = function (inputEl, studentIndex, questionIndex) {
  let rawVal = inputEl.value.trim().toUpperCase();
  if (rawVal !== '' && !['A', 'B', 'C', 'D', 'E', '-', '?'].includes(rawVal)) {
    rawVal = '?';
  }
  inputEl.value = rawVal;

  const student = appState.students[studentIndex];
  const qCount = Number(appState.config.jumlahSoal) || 20;

  while (student.answers.length < qCount) {
    student.answers.push('');
  }
  student.answers[questionIndex] = rawVal;

  const td = $(`td-cell-${studentIndex}-${questionIndex}`);
  if (td) {
    td.classList.remove('cell-warning', 'cell-empty', 'cell-valid');
    if (rawVal === '?') td.classList.add('cell-warning');
    else if (rawVal === '-') td.classList.add('cell-empty');
    else td.classList.add('cell-valid');
  }

  saveState();
  renderStudentCard(studentIndex);
};

window.openZoomModal = function (studentIndex) {
  const student = appState.students[studentIndex];
  if (!student || !student.imageDataUrl) return;

  const modal = $('imageModal');
  const modalImg = $('modalImage');
  const modalTitle = $('modalTitle');
  if (!modal || !modalImg || !modalTitle) return;

  modalTitle.textContent = student.name
    ? `Lembar Jawaban — Siswa ${student.id} (${student.name})`
    : `Lembar Jawaban — Siswa ${student.id}`;

  modalImg.src = student.debugOverlayUrl || student.imageDataUrl;

  modal.classList.remove('hidden');
  modal.classList.add('flex');
};

function closeZoomModal() {
  const modal = $('imageModal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

// ==========================================
// 7. GENERATOR TEMPLATE LJK SIAP CETAK (POPUP PRINT)
// ==========================================
function openPrintableLjkTemplate() {
  const qCount = Number(appState.config.jumlahSoal) || 20;
  const rowsPerCol = 10;
  const cols = Math.ceil(qCount / rowsPerCol);

  const mapel = escapeHtml(appState.config.mataPelajaran || '........................................');
  const kelas = escapeHtml(appState.config.kelasRombel || appState.config.tingkatKelas || '....................');
  const jenis = escapeHtml(appState.config.jenisAsesmen || 'Asesmen Pilihan Ganda');

  let columnsHtml = '';
  for (let c = 0; c < cols; c++) {
    let rowsHtml = '';
    for (let r = 0; r < rowsPerCol; r++) {
      const qNum = c * rowsPerCol + r + 1;
      if (qNum > qCount) break;
      rowsHtml += `
        <div class="q-row">
          <span class="q-num">${qNum}.</span>
          <div class="bubbles">
            <span class="bubble">A</span>
            <span class="bubble">B</span>
            <span class="bubble">C</span>
            <span class="bubble">D</span>
            <span class="bubble">E</span>
          </div>
        </div>`;
    }
    columnsHtml += `<div class="q-col">${rowsHtml}</div>`;
  }

  const printWin = window.open('', '_blank', 'width=900,height=750');
  if (!printWin) {
    showToast('Izinkan pop-up browser untuk membuka halaman cetak LJK.', 'warning');
    return;
  }

  printWin.document.write(`
    <!DOCTYPE html>
    <html lang="id">
    <head>
      <meta charset="UTF-8" />
      <title>Cetak LJK OMR (${qCount} Soal)</title>
      <style>
        body { font-family: Arial, sans-serif; margin: 24px; color: #111; }
        .toolbar { margin-bottom: 16px; display: flex; gap: 10px; align-items: center; }
        .btn-print { background: #4f46e5; color: #fff; border: none; padding: 10px 18px; border-radius: 8px; font-weight: bold; cursor: pointer; }
        .header { border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 18px; max-width: 760px; margin-left: auto; margin-right: auto; }
        .header h2 { margin: 0 0 8px 0; font-size: 16px; text-transform: uppercase; }
        .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 24px; font-size: 13px; }
        .omr-frame {
          position: relative;
          border: 1px solid #cbd5e1;
          padding: 46px 42px;
          max-width: 760px;
          margin: 0 auto;
          background: #fff;
        }
        .anchor { position: absolute; width: 24px; height: 24px; background: #000; }
        .tl { top: 12px; left: 12px; }
        .tr { top: 12px; right: 12px; }
        .bl { bottom: 12px; left: 12px; }
        .br { bottom: 12px; right: 12px; }
        .grid { display: grid; grid-template-columns: repeat(${cols}, 1fr); gap: 20px; }
        .q-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 11px; font-size: 12px; }
        .q-num { width: 24px; font-weight: bold; }
        .bubbles { display: flex; gap: 7px; }
        .bubble {
          width: 19px; height: 19px; border: 1.5px solid #222; border-radius: 50%;
          display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: bold;
        }
        .note { max-width: 760px; margin: 12px auto 0; font-size: 11px; color: #475569; }
        @media print {
          .toolbar { display: none; }
          .omr-frame { border: none; }
        }
      </style>
    </head>
    <body>
      <div class="toolbar">
        <button class="btn-print" onclick="window.print()">Cetak Sekarang (Ctrl+P)</button>
        <span style="font-size:12px; color:#475569;">Gunakan ukuran kertas A4 / F4. Pastikan 4 kotak hitam sudut tercetak jelas.</span>
      </div>
      <div class="header">
        <h2>Lembar Jawaban Pilihan Ganda — ${jenis}</h2>
        <div class="meta">
          <div><strong>Mata Pelajaran:</strong> ${mapel}</div>
          <div><strong>Kelas / Rombel:</strong> ${kelas}</div>
          <div><strong>Nama Siswa:</strong> ___________________________</div>
          <div><strong>No. Absen:</strong> __________</div>
        </div>
      </div>
      <div class="omr-frame">
        <div class="anchor tl"></div>
        <div class="anchor tr"></div>
        <div class="anchor bl"></div>
        <div class="anchor br"></div>
        <div class="grid">${columnsHtml}</div>
      </div>
      <p class="note">Petunjuk: Hitamkan penuh atau beri tanda silang (X) tebal menggunakan pensil 2B atau pulpen hitam pada pilihan A, B, C, D, atau E.</p>
    </body>
    </html>
  `);
  printWin.document.close();
}

// ==========================================
// 8. EKSPOR EXCEL TSV (jwbnpg), CSV, & JSON
// ==========================================
async function copyTsvForExcel() {
  const qCount = Number(appState.config.jumlahSoal) || 20;
  const rows = [];

  for (let i = 0; i < TOTAL_STUDENTS; i++) {
    const student = appState.students[i];
    const rowCells = [];

    for (let q = 0; q < qCount; q++) {
      const val = student.answers && student.answers[q] ? student.answers[q] : '';
      rowCells.push(val);
    }
    rows.push(rowCells.join('\t'));
  }

  const tsvString = rows.join('\n');

  try {
    await navigator.clipboard.writeText(tsvString);
    showToast("Berhasil disalin! Buka Excel sheet 'jwbnpg', klik sel F13, lalu tekan Ctrl+V.", 'success', 6000);
  } catch {
    const tempArea = document.createElement('textarea');
    tempArea.value = tsvString;
    document.body.appendChild(tempArea);
    tempArea.select();
    document.execCommand('copy');
    document.body.removeChild(tempArea);
    showToast("Berhasil disalin! Buka Excel sheet 'jwbnpg', klik sel F13, lalu tekan Ctrl+V.", 'success', 6000);
  }
}

function downloadCsv() {
  const qCount = Number(appState.config.jumlahSoal) || 20;
  const headers = ['No', 'Nama Siswa'];
  for (let q = 1; q <= qCount; q++) headers.push(`Soal ${q}`);

  const csvRows = [headers.join(',')];
  appState.students.forEach((student) => {
    const safeName = `"${(student.name || `Siswa ${student.id}`).replace(/"/g, '""')}"`;
    const row = [student.id, safeName];
    for (let q = 0; q < qCount; q++) {
      row.push(student.answers[q] || '');
    }
    csvRows.push(row.join(','));
  });

  const blob = new Blob(['\uFEFF' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, buildExportFilename('csv'));
}

function downloadJson() {
  const exportPayload = {
    exportedAt: new Date().toISOString(),
    config: appState.config,
    results: appState.students.map((s) => ({
      no: s.id,
      name: s.name || `Siswa ${s.id}`,
      status: s.status,
      answers: s.answers.slice(0, Number(appState.config.jumlahSoal) || 20),
    })),
  };

  const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
  triggerDownload(blob, buildExportFilename('json'));
}

function buildExportFilename(ext) {
  const rombel = (appState.config.kelasRombel || 'Kelas').replace(/[^a-zA-Z0-9_-]/g, '_');
  const mapel = (appState.config.mataPelajaran || 'Mapel').replace(/[^a-zA-Z0-9_-]/g, '_');
  const jenis = (appState.config.jenisAsesmen || 'Asesmen').replace(/\s+/g, '_');
  return `Rekap_PG_${jenis}_${rombel}_${mapel}.${ext}`;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ==========================================
// 9. TOAST & INISIALISASI EVENT LISTENERS
// ==========================================
function showToast(message, type = 'info', duration = 4000) {
  const container = $('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  const styles = {
    success: 'bg-emerald-900 text-white border-emerald-700',
    error: 'bg-rose-900 text-white border-rose-700',
    warning: 'bg-amber-800 text-white border-amber-600',
    info: 'bg-slate-800 text-white border-slate-700',
  };

  toast.className = `pointer-events-auto toast-enter rounded-xl border px-4 py-3 text-xs font-medium shadow-lg flex items-start gap-2.5 ${
    styles[type] || styles.info
  }`;
  toast.innerHTML = `<span class="flex-1 leading-relaxed">${escapeHtml(message)}</span>`;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    setTimeout(() => toast.remove(), 200);
  }, duration);
}

document.addEventListener('DOMContentLoaded', async () => {
  await loadState();
  refreshIcons();

  // Sinkronkan form konfigurasi
  ['tingkatKelas', 'programKeahlian', 'jenisAsesmen', 'mataPelajaran', 'kelasRombel'].forEach((id) => {
    const el = $(id);
    if (el) {
      el.value = appState.config[id] || '';
      el.addEventListener('change', (e) => {
        appState.config[id] = e.target.value;
        saveState();
      });
    }
  });

  // Slider Sensitivitas Arsiran
  const thresholdInput = $('fillThresholdInput');
  const thresholdLabel = $('thresholdValueLabel');
  if (thresholdInput) {
    thresholdInput.value = appState.config.fillThreshold;
    if (thresholdLabel) thresholdLabel.textContent = `${Math.round(appState.config.fillThreshold * 100)}%`;

    thresholdInput.addEventListener('input', (e) => {
      const val = Number(e.target.value) || 0.36;
      appState.config.fillThreshold = val;
      if (thresholdLabel) thresholdLabel.textContent = `${Math.round(val * 100)}%`;
      saveState();
    });
  }

  const radioSoal = document.querySelector(`input[name="jumlahSoal"][value="${appState.config.jumlahSoal}"]`);
  if (radioSoal) radioSoal.checked = true;

  renderStudentGrid();
  renderMatrixTable();

  document.querySelectorAll('input[name="jumlahSoal"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      appState.config.jumlahSoal = Number(e.target.value);
      saveState();
      renderStudentGrid();
      renderMatrixTable();
    });
  });

  // Upload Massal & Scan Massal
  $('bulkUploadInput')?.addEventListener('change', handleBulkImageUpload);
  $('processAllBtn')?.addEventListener('click', processAllUploadedStudents);
  $('openPrintLjkBtn')?.addEventListener('click', openPrintableLjkTemplate);

  // Modal Paste Nama Siswa
  const pasteModal = $('pasteNamesModal');
  $('openPasteNamesBtn')?.addEventListener('click', () => {
    const existingNames = appState.students.map((s) => s.name).join('\n').trimEnd();
    const textarea = $('namesTextarea');
    if (textarea) textarea.value = existingNames;
    pasteModal?.classList.remove('hidden');
    pasteModal?.classList.add('flex');
  });

  const closePasteModal = () => {
    pasteModal?.classList.add('hidden');
    pasteModal?.classList.remove('flex');
  };

  $('closePasteNamesBtn')?.addEventListener('click', closePasteModal);
  $('cancelPasteNamesBtn')?.addEventListener('click', closePasteModal);

  $('savePasteNamesBtn')?.addEventListener('click', () => {
    const textarea = $('namesTextarea');
    if (!textarea) return;
    const lines = textarea.value.split(/\r?\n/);
    for (let i = 0; i < TOTAL_STUDENTS; i++) {
      appState.students[i].name = (lines[i] || '').trim();
    }
    saveState();
    renderStudentGrid();
    renderMatrixTable();
    closePasteModal();
    showToast('Daftar nama siswa berhasil diperbarui.', 'success');
  });

  // Modal Zoom Image
  $('closeImageModalBtn')?.addEventListener('click', closeZoomModal);
  $('imageModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'imageModal') closeZoomModal();
  });

  // Ekspor & Reset
  $('copyExcelBtn')?.addEventListener('click', copyTsvForExcel);
  $('downloadCsvBtn')?.addEventListener('click', downloadCsv);
  $('downloadJsonBtn')?.addEventListener('click', downloadJson);

  $('resetDataBtn')?.addEventListener('click', async () => {
    const confirmed = confirm(
      'Yakin ingin menghapus seluruh foto, nama siswa, dan hasil jawaban di kelas ini?'
    );
    if (!confirmed) return;

    await ImageDB.clearAll();
    appState.students = createDefaultStudents();
    saveState();
    renderStudentGrid();
    renderMatrixTable();
    showToast('Seluruh data kelas berhasil di-reset.', 'info');
  });
});