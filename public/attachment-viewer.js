(function initAttachmentViewer() {
  const MODAL_ID = 'attachment-preview-modal';

  function ensureModal() {
    let modal = document.getElementById(MODAL_ID);
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = MODAL_ID;
    modal.className = 'modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `
      <div class="modal-card modal-viewer">
        <div class="viewer-header">
          <div class="viewer-title-wrap">
            <strong id="viewer-file-name">Attachment Preview</strong>
            <small id="viewer-file-meta" class="muted"></small>
          </div>
          <div class="btn-group">
            <a id="viewer-download-btn" class="btn btn-xs btn-outline" href="#" download>⬇ Download</a>
            <button type="button" class="btn btn-xs btn-danger" onclick="closeAttachmentPreview()">✕ Close</button>
          </div>
        </div>
        <div id="viewer-body" class="viewer-body"></div>
      </div>
    `;
    modal.addEventListener('click', (e) => {
      if (e.target === modal) window.closeAttachmentPreview();
    });
    document.body.appendChild(modal);
    return modal;
  }

  function detectFileKind(url, name, mimeType) {
    const mime = String(mimeType || '').toLowerCase();
    const target = `${name || ''} ${url || ''}`.toLowerCase();

    if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|jfif|ico)(\?|$)/.test(target)) {
      return 'image';
    }
    if (mime === 'application/pdf' || /\.pdf(\?|$)/.test(target)) {
      return 'pdf';
    }
    if (mime.startsWith('video/') || /\.(mp4|webm|mov|ogg)(\?|$)/.test(target)) {
      return 'video';
    }
    if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|aac|flac)(\?|$)/.test(target)) {
      return 'audio';
    }
    if (mime.startsWith('text/') || mime === 'application/json' || /\.(txt|csv|json|md|log)(\?|$)/.test(target)) {
      return 'text';
    }
    return 'other';
  }

  window.openAttachmentPreview = function ({ url, name, size, mimeType } = {}) {
    if (!url) return;
    const modal = ensureModal();
    const nameEl = document.getElementById('viewer-file-name');
    const metaEl = document.getElementById('viewer-file-meta');
    const dlBtn = document.getElementById('viewer-download-btn');
    const bodyEl = document.getElementById('viewer-body');

    const displayName = name || decodeURIComponent(url.split('/').pop() || 'Attached File');
    nameEl.textContent = displayName;
    metaEl.textContent = size || '';
    dlBtn.href = url;
    dlBtn.setAttribute('download', displayName);

    const kind = detectFileKind(url, displayName, mimeType);
    bodyEl.innerHTML = '';

    if (kind === 'image') {
      const img = document.createElement('img');
      img.src = url;
      img.alt = displayName;
      img.className = 'viewer-image';
      bodyEl.appendChild(img);
    } else if (kind === 'pdf') {
      const frame = document.createElement('iframe');
      frame.src = url;
      frame.title = displayName;
      frame.className = 'viewer-frame';
      bodyEl.appendChild(frame);
    } else if (kind === 'video') {
      const video = document.createElement('video');
      video.src = url;
      video.controls = true;
      video.className = 'viewer-media';
      bodyEl.appendChild(video);
    } else if (kind === 'audio') {
      const audio = document.createElement('audio');
      audio.src = url;
      audio.controls = true;
      audio.style.width = '100%';
      bodyEl.appendChild(audio);
    } else if (kind === 'text') {
      const pre = document.createElement('pre');
      pre.className = 'viewer-text';
      pre.textContent = 'Loading file preview...';
      bodyEl.appendChild(pre);
      fetch(url)
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error('Failed to load file'))))
        .then((txt) => {
          pre.textContent = txt;
        })
        .catch(() => {
          pre.textContent = 'Unable to preview this file inline. Use Download above.';
        });
    } else {
      const box = document.createElement('div');
      box.className = 'viewer-fallback';
      box.innerHTML = `
        <div class="viewer-fallback-icon">📄</div>
        <strong>${displayName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</strong>
        <p class="muted">Inline preview is not available for this file type.</p>
        <a class="btn btn-primary" href="${url.replace(/"/g, '&quot;')}" download="${displayName.replace(/"/g, '&quot;')}">⬇ Download File</a>
      `;
      bodyEl.appendChild(box);
    }

    modal.classList.remove('hidden');
  };

  window.closeAttachmentPreview = function () {
    const modal = document.getElementById(MODAL_ID);
    if (!modal) return;
    modal.classList.add('hidden');
    const bodyEl = document.getElementById('viewer-body');
    if (bodyEl) bodyEl.innerHTML = '';
  };

  document.addEventListener('click', (e) => {
    const link = e.target.closest('a.attachment-chip, .attach-preview-item a[href^="/uploads/"]');
    if (!link) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
    e.preventDefault();

    const url = link.getAttribute('href');
    const dataName = link.getAttribute('data-file-name');
    const dataSize = link.getAttribute('data-file-size');
    const dataMime = link.getAttribute('data-file-mime');

    let fallbackName = dataName;
    if (!fallbackName) {
      const small = link.querySelector('small');
      const rawText = link.textContent || '';
      fallbackName = (small ? rawText.replace(small.textContent, '') : rawText).replace(/^📎\s*/, '').trim();
    }
    const fallbackSize = dataSize || (link.querySelector('small')?.textContent || '').replace(/[()]/g, '').trim();

    window.openAttachmentPreview({
      url,
      name: fallbackName,
      size: fallbackSize,
      mimeType: dataMime
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.closeAttachmentPreview();
  });
})();
