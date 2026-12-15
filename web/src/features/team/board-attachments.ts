export async function attachPicture(threadId: string, answerEventId: string, file: File) {
  if (file.size > 6 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('请选择 6 MB 以内的 PNG、JPEG 或 WebP 图片');
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
  await window.piApi.teamBoardAttachImage(threadId, { answerEventId, dataUrl, alt: '画板配图' });
}
