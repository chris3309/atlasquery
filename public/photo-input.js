const maxEdge = 1600;
const maxFileBytes = 40 * 1024 * 1024;

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('The photo could not be read.'));
    reader.readAsDataURL(blob);
  });
}

// Re-encoding through a canvas resizes the upload and drops EXIF metadata such as GPS tags.
export async function preparePhoto(file) {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file.');
  if (file.size > maxFileBytes) throw new Error('Choose an image under 40 MB.');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This browser cannot read that image. Use a JPEG, PNG, or WebP photo.');
  }
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
  if (!blob) throw new Error('The photo could not be prepared.');
  return { name: file.name || 'Pasted image', dataUrl: await readDataUrl(blob), previewUrl: URL.createObjectURL(blob) };
}

export function createPhotoInput(container, onChange, onStatus) {
  const input = container.querySelector('#photo-file');
  const drop = container.querySelector('#photo-drop');
  const preview = container.querySelector('#photo-preview');
  const thumb = container.querySelector('#photo-thumb');
  const name = container.querySelector('#photo-name');
  const remove = container.querySelector('#photo-remove');
  let photo = null;
  let version = 0;

  function show(next) {
    if (photo) URL.revokeObjectURL(photo.previewUrl);
    photo = next;
    preview.hidden = !photo;
    drop.hidden = Boolean(photo);
    if (photo) {
      thumb.src = photo.previewUrl;
      name.textContent = photo.name;
    } else {
      thumb.removeAttribute('src');
      name.textContent = '';
    }
    onChange(photo);
  }

  async function attach(file) {
    const current = ++version;
    onStatus('Preparing the photo…');
    try {
      const prepared = await preparePhoto(file);
      if (current !== version) {
        URL.revokeObjectURL(prepared.previewUrl);
        return;
      }
      show(prepared);
    } catch (error) {
      if (current === version) onStatus(error.message, true);
    }
  }

  const imageFile = files => Array.from(files ?? []).find(file => file.type.startsWith('image/'));
  drop.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    if (file) attach(file);
  });
  container.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    container.classList.add('dragging');
  });
  container.addEventListener('dragleave', event => {
    if (!container.contains(event.relatedTarget)) container.classList.remove('dragging');
  });
  container.addEventListener('drop', event => {
    event.preventDefault();
    container.classList.remove('dragging');
    const file = imageFile(event.dataTransfer?.files);
    if (file) attach(file);
    else onStatus('Drop an image file.', true);
  });
  remove.addEventListener('click', () => {
    version++;
    show(null);
    drop.focus();
  });

  return {
    get: () => photo,
    pasted(event) {
      const file = imageFile(event.clipboardData?.files);
      if (!file) return false;
      event.preventDefault();
      attach(file);
      return true;
    }
  };
}
