(function () {
    'use strict';

    var DEFAULTS = {
        max_dimension: 1920, // longest side of a captured photo, in pixels
        quality: 0.9         // JPEG quality of a captured photo, 0 to 1
    };

    // Lower qualities to try when a captured photo is over the size limit.
    var FALLBACK_QUALITIES = [0.75, 0.6, 0.45];

    var EXTENSION_ALIASES = { jpg: 'jpeg', tif: 'tiff' };

    var TEMPLATE = `
        <header class="qp-bar">
            <select class="qp-source" aria-label="Camera" hidden></select>
            <button type="button" class="qp-button qp-close">Cancel</button>
        </header>
        <p class="qp-error" role="alert"></p>
        <section class="qp-view qp-camera" aria-label="Camera">
            <div class="qp-stage">
                <video class="qp-video" autoplay muted playsinline></video>
                <div class="qp-status">
                    <p class="qp-status-text" role="status"></p>
                    <button type="button" class="qp-button qp-retry" hidden>Try again</button>
                </div>
            </div>
            <p class="qp-hint">You can also drop or paste a file here</p>
            <div class="qp-controls">
                <button type="button" class="qp-button qp-upload">Upload file</button>
                <button type="button" class="qp-shutter" aria-label="Take picture" disabled></button>
                <button type="button" class="qp-button qp-flip" hidden>Flip camera</button>
                <input type="file" class="qp-file" hidden>
            </div>
        </section>
        <section class="qp-view qp-preview" aria-label="Preview" hidden>
            <div class="qp-stage">
                <img class="qp-image" alt="Preview">
                <div class="qp-document" hidden>
                    <strong class="qp-document-type"></strong>
                    <span>No preview available</span>
                </div>
            </div>
            <p class="qp-hint qp-details"></p>
            <div class="qp-controls">
                <button type="button" class="qp-button qp-back">Retake</button>
                <button type="button" class="qp-button qp-primary qp-save">Save</button>
            </div>
        </section>`;

    var current = null; // only one dialog can be open at a time

    function normalize(value) {
        value = String(value || '').toLowerCase().replace(/^\./, '');
        return EXTENSION_ALIASES[value] || value;
    }

    function formatSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1048576) return Math.round(bytes / 1024) + ' KB';
        return parseFloat((bytes / 1048576).toFixed(1)) + ' MB';
    }

    function canvasToBlob(canvas, quality) {
        return new Promise(function (resolve, reject) {
            canvas.toBlob(function (blob) {
                if (blob) resolve(blob);
                else reject(new Error('Could not encode the photo'));
            }, 'image/jpeg', quality);
        });
    }

    /**
     * A selected or captured file plus the rules it is checked against.
     * Any extra config properties are kept, so they come back with the result.
     */
    class QuickPicFile {
        constructor(config) {
            this.config = config || {};
            Object.assign(this, this.config);
        }

        // Fresh file with the same rules, so nothing leaks between selections.
        copy() {
            return new QuickPicFile(Object.assign({}, this.config, {
                supported_extensions: this.supported_extensions,
                supported_types: this.supported_types || this.supportedTypes,
                size_limit: this.size_limit
            }));
        }

        // Validates using metadata only; the contents are not read.
        load(blob, name) {
            var mime = (blob.type || '').toLowerCase().split(';')[0].split('/');
            var parts = (name || '').split('.');
            var name_extension = parts.length > 1 ? parts.pop().toLowerCase() : '';

            this.blob = blob;
            this.base64 = null;
            this.name = name;
            this.size = blob.size;
            this.lastModified = blob.lastModified || Date.now();
            this.type = mime[0];
            this.extension = mime[1] || name_extension;

            // Some formats have a MIME subtype unlike their extension, or no
            // MIME type at all (.ppm), so the filename is checked too.
            if (!this.isExtensionSupported() && this.isExtensionSupported(name_extension)) {
                this.extension = name_extension;
            }

            this.is_type_supported = this.isTypeSupported();
            this.is_extension_supported = this.isExtensionSupported();
            this.is_size_supported = this.isSizeSupported();
            this.is_supported = this.is_type_supported && this.is_extension_supported && this.is_size_supported;
            return this.is_supported;
        }

        // Entries can be a general type ("image") or a full one ("image/png").
        isTypeSupported() {
            var supported = (this.supported_types || this.supportedTypes || []).map(function (type) {
                return type.toLowerCase();
            });
            var mime = (this.blob && this.blob.type || '').toLowerCase().split(';')[0];
            return !supported.length || supported.includes(this.type) || supported.includes(mime);
        }

        isExtensionSupported(extension) {
            var supported = (this.supported_extensions || []).map(normalize);
            return !supported.length || supported.includes(normalize(extension === undefined ? this.extension : extension));
        }

        isSizeSupported() {
            return !this.size_limit || this.size <= this.size_limit;
        }

        getError() {
            if (this.is_supported) return '';
            if (!this.is_type_supported || !this.is_extension_supported) {
                var supported = this.supported_extensions || [];
                return 'That file type isn’t supported.' + (supported.length ? ' Use ' + supported.join(', ') + '.' : '');
            }
            return 'That file is too large (' + formatSize(this.size) + '). The limit is ' + formatSize(this.size_limit) + '.';
        }

        readBase64() {
            var me = this;
            return new Promise(function (resolve, reject) {
                var reader = new FileReader();
                reader.onload = function () {
                    me.base64 = reader.result;
                    resolve(me.base64);
                };
                reader.onerror = function () { reject(reader.error); };
                reader.readAsDataURL(me.blob);
            });
        }
    }

    /**
     * Opens the capture dialog. On save, dispatches "quickpicresults" on
     * document with the QuickPicFile as event.detail.
     */
    class QuickPic {
        constructor(config) {
            this.config = Object.assign({}, DEFAULTS, config);
            this.rules = this.config.file instanceof QuickPicFile
                ? this.config.file
                : new QuickPicFile(this.config.file);
            this.file = null;
            this.stream = null;
            this.cameras = [];
            this.request = 0; // identifies the latest camera request
            this.closed = false;
            this.preview_url = null;
            this.listeners = new AbortController();

            if (current) current.close();
            current = this;

            this.show();
            this.startEventListeners();
            this.startCamera({ facingMode: { ideal: 'environment' } });
        }

        show() {
            var dialog = document.createElement('dialog');
            dialog.id = 'quickpic';
            dialog.className = 'quickpic-dialog';
            dialog.setAttribute('aria-label', 'Add a picture');
            dialog.innerHTML = TEMPLATE;
            this.dialog = dialog;

            var find = function (name) { return dialog.querySelector('.qp-' + name); };
            this.elements = {
                back: find('back'),
                camera: find('camera'),
                close: find('close'),
                details: find('details'),
                document: find('document'),
                document_type: find('document-type'),
                error: find('error'),
                file: find('file'),
                flip: find('flip'),
                image: find('image'),
                preview: find('preview'),
                retry: find('retry'),
                save: find('save'),
                shutter: find('shutter'),
                source: find('source'),
                status: find('status'),
                status_text: find('status-text'),
                upload: find('upload'),
                video: find('video')
            };

            var extensions = this.rules.supported_extensions || [];
            this.elements.file.accept = extensions.length
                ? extensions.map(function (extension) { return '.' + extension.replace(/^\./, ''); }).join(',')
                : 'image/*,.pdf';

            document.body.appendChild(dialog);
            dialog.showModal();
        }

        startEventListeners() {
            var me = this;
            var el = me.elements;
            var on = function (target, name, handler) {
                target.addEventListener(name, handler, { signal: me.listeners.signal });
            };

            on(el.close, 'click', function () { me.close(); });
            on(me.dialog, 'close', function () { me.close(); }); // Esc
            on(el.shutter, 'click', function () { me.takePicture(); });
            on(el.flip, 'click', function () { me.flipCamera(); });
            on(el.back, 'click', function () { me.closePreview(); });
            on(el.save, 'click', function () { me.save(); });
            on(el.upload, 'click', function () { el.file.click(); });
            on(el.retry, 'click', function () { me.startCamera(me.last_constraints); });
            on(el.source, 'change', function () {
                me.startCamera({ deviceId: { exact: el.source.value } });
            });
            on(el.file, 'change', function () {
                var file = el.file.files[0];
                if (file) me.selectFile(file);
                el.file.value = ''; // lets the same file be chosen again
            });

            // Browsers can't render every format (TIFF, PPM).
            on(el.image, 'error', function () { me.showDocument(); });

            on(me.dialog, 'dragover', function (e) {
                e.preventDefault();
                me.dialog.classList.add('qp-dragging');
            });
            on(me.dialog, 'dragleave', function (e) {
                if (!me.dialog.contains(e.relatedTarget)) me.dialog.classList.remove('qp-dragging');
            });
            on(me.dialog, 'drop', function (e) {
                e.preventDefault();
                me.dialog.classList.remove('qp-dragging');
                if (e.dataTransfer.files[0]) me.selectFile(e.dataTransfer.files[0]);
            });
            on(document, 'paste', function (e) {
                var file = e.clipboardData && e.clipboardData.files[0];
                if (!file) return;
                e.preventDefault();
                me.selectFile(file);
            });

            if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
                on(navigator.mediaDevices, 'devicechange', function () { me.updateCameras(); });
            }
        }

        async startCamera(constraints, fallback) {
            var me = this;
            var request = ++me.request;
            var isStale = function () { return me.closed || request !== me.request; };

            me.stopCamera();
            me.last_constraints = constraints;

            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                me.setStatus(window.isSecureContext === false
                    ? 'The camera needs a secure (HTTPS) page. You can still upload a file.'
                    : 'This browser doesn’t support camera access. You can still upload a file.');
                return;
            }

            me.setStatus('Starting camera…');

            try {
                var stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: Object.assign({
                        width: { ideal: me.config.max_dimension },
                        height: { ideal: Math.round(me.config.max_dimension * 9 / 16) }
                    }, constraints)
                });

                // Closed or switched while the permission prompt was open.
                if (isStale()) {
                    stream.getTracks().forEach(function (track) { track.stop(); });
                    return;
                }

                me.stream = stream;
                stream.getVideoTracks()[0].addEventListener('ended', function () {
                    if (me.stream !== stream) return;
                    me.stopCamera();
                    me.setStatus('The camera was disconnected.', true);
                });

                me.elements.video.srcObject = stream;
                await me.elements.video.play();
                if (isStale() || me.stream !== stream) return;

                me.setStatus('');
                me.elements.shutter.disabled = false;
                if (document.activeElement === me.elements.close || document.activeElement === document.body) {
                    me.elements.shutter.focus();
                }
                me.updateCameras();
            } catch (error) {
                if (isStale()) return;
                if (fallback && error.name === 'OverconstrainedError') {
                    me.startCamera(fallback);
                    return;
                }
                console.warn('QuickPic camera error:', error);
                me.stopCamera();
                me.setStatus(me.getCameraError(error), true);
            }
        }

        stopCamera() {
            if (this.stream) {
                this.stream.getTracks().forEach(function (track) { track.stop(); });
                this.stream = null;
            }
            this.elements.video.srcObject = null;
            this.elements.shutter.disabled = true;
        }

        getCameraError(error) {
            switch (error.name) {
                case 'NotAllowedError':
                    return 'Camera access is blocked. Allow it in your browser settings, or upload a file.';
                case 'NotFoundError':
                case 'OverconstrainedError':
                    return 'No camera was found. You can still upload a file.';
                case 'NotReadableError':
                    return 'The camera is being used by another app. Close it and try again, or upload a file.';
                default:
                    return 'The camera couldn’t start. Try again, or upload a file.';
            }
        }

        getCameraSettings() {
            return this.stream ? this.stream.getVideoTracks()[0].getSettings() : {};
        }

        // Labels and ids are only complete once permission has been granted.
        async updateCameras() {
            try {
                var devices = await navigator.mediaDevices.enumerateDevices();
            } catch (error) {
                console.warn('QuickPic could not list cameras:', error);
                return;
            }
            if (this.closed) return;

            this.cameras = devices.filter(function (device) {
                return device.kind === 'videoinput' && device.deviceId;
            });
            this.elements.source.replaceChildren(...this.cameras.map(function (camera, i) {
                return new Option(camera.label || 'Camera ' + (i + 1), camera.deviceId);
            }));
            var active = this.getCameraSettings().deviceId;
            if (active) this.elements.source.value = active;

            this.elements.flip.hidden = this.cameras.length < 2;
            this.updateSourceVisibility();
        }

        // Flip is enough for two cameras; more need a list.
        updateSourceVisibility() {
            this.elements.source.hidden = this.cameras.length < 3 || this.elements.camera.hidden;
        }

        flipCamera() {
            if (!this.cameras.length) return;
            var settings = this.getCameraSettings();
            var index = this.cameras.findIndex(function (camera) { return camera.deviceId === settings.deviceId; });
            var next = { deviceId: { exact: this.cameras[(index + 1) % this.cameras.length].deviceId } };

            // Phones often have several rear lenses, so switch sides if possible.
            if (settings.facingMode) {
                var facing = settings.facingMode === 'user' ? 'environment' : 'user';
                this.startCamera({ facingMode: { exact: facing } }, next);
            } else {
                this.startCamera(next);
            }
        }

        async takePicture() {
            var video = this.elements.video;
            if (!this.stream || !video.videoWidth) return;

            this.setError('');
            this.elements.shutter.disabled = true;

            try {
                var scale = Math.min(1, this.config.max_dimension / Math.max(video.videoWidth, video.videoHeight));
                var canvas = document.createElement('canvas');
                canvas.width = Math.round(video.videoWidth * scale);
                canvas.height = Math.round(video.videoHeight * scale);
                canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);

                var limit = this.rules.size_limit;
                var blob = await canvasToBlob(canvas, this.config.quality);
                for (var quality of FALLBACK_QUALITIES) {
                    if (!limit || blob.size <= limit) break;
                    if (quality < this.config.quality) blob = await canvasToBlob(canvas, quality);
                }

                if (!this.closed) this.selectFile(blob, 'photo-' + Date.now() + '.jpg', true);
            } catch (error) {
                console.warn('QuickPic capture error:', error);
                this.setError('The photo couldn’t be taken. Please try again.');
            } finally {
                this.elements.shutter.disabled = !this.stream;
            }
        }

        selectFile(blob, name, is_photo) {
            var file = this.rules.copy();
            if (!file.load(blob, name || blob.name)) {
                this.setError(file.getError());
                return;
            }
            this.file = file;
            this.openPreview(is_photo);
        }

        openPreview(is_photo) {
            var el = this.elements;
            this.setError('');
            this.clearPreview();

            el.document_type.textContent = this.file.extension.toUpperCase() || 'FILE';
            el.details.textContent = this.file.name + ' · ' + formatSize(this.file.size);
            el.back.textContent = is_photo ? 'Retake' : 'Choose another';

            if (this.file.type === 'image') {
                this.preview_url = URL.createObjectURL(this.file.blob);
                el.image.src = this.preview_url;
                el.image.hidden = false;
                el.document.hidden = true;
            } else {
                this.showDocument();
            }

            el.camera.hidden = true;
            el.preview.hidden = false;
            this.updateSourceVisibility();
            el.save.focus();
        }

        showDocument() {
            this.elements.image.hidden = true;
            this.elements.document.hidden = false;
        }

        closePreview() {
            var el = this.elements;
            this.file = null;
            this.setError('');
            this.clearPreview();
            el.preview.hidden = true;
            el.camera.hidden = false;
            this.updateSourceVisibility();

            // Some mobile browsers pause a video while it is hidden.
            if (this.stream) el.video.play().catch(function () {});
            (el.shutter.disabled ? el.upload : el.shutter).focus();
        }

        clearPreview() {
            if (!this.preview_url) return;
            this.elements.image.removeAttribute('src');
            URL.revokeObjectURL(this.preview_url);
            this.preview_url = null;
        }

        async save() {
            var file = this.file;
            this.elements.save.disabled = true;
            try {
                await file.readBase64();
                // Ignore the result if the user cancelled or changed file.
                if (this.closed || this.file !== file) return;
                document.dispatchEvent(new CustomEvent('quickpicresults', { detail: file }));
                this.close();
            } catch (error) {
                console.warn('QuickPic read error:', error);
                this.setError('That file couldn’t be read. Please choose it again.');
            } finally {
                this.elements.save.disabled = false;
            }
        }

        setStatus(text, can_retry) {
            this.elements.status_text.textContent = text;
            this.elements.retry.hidden = !can_retry;
            this.elements.status.hidden = !text;
        }

        setError(text) {
            this.elements.error.textContent = text;
        }

        close() {
            if (this.closed) return;
            this.closed = true;
            this.listeners.abort();
            this.stopCamera();
            this.clearPreview();
            this.dialog.close(); // also returns focus to where it was
            this.dialog.remove();
            if (current === this) current = null;
        }
    }

    window.QuickPic = QuickPic;
    window.QuickPicFile = QuickPicFile;
})();
