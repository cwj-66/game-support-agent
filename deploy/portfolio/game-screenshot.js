const dialog = document.getElementById('screenshot-dialog');
const zoomImage = document.getElementById('zoom-image');

document.querySelectorAll('.zoom-open').forEach(button => {
  button.addEventListener('click', () => {
    zoomImage.src = button.dataset.zoomSrc;
    zoomImage.alt = button.querySelector('img').alt;
    dialog.showModal();
  });
});

document.getElementById('zoom-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', event => {
  if (event.target === dialog) dialog.close();
});
