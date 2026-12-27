export interface ImageUiMessages {
  imageTooLarge?: string;
}

export const imageKoUi: ImageUiMessages = {
  imageTooLarge:
    "이미지가 표시 한도(총 16,777,216픽셀, 한 변 8,192픽셀)를 초과합니다. 해상도를 낮춘 이미지는 열 수 있습니다.",
};

export const imageEnUi: ImageUiMessages = {
  imageTooLarge:
    "The image exceeds the display limit (16,777,216 pixels in total, 8,192 pixels per side). A lower resolution version will open.",
};
