# QuickPic

A small, dependency-free dialog for taking a photo or choosing a file in the browser.

Open `index.html` for a demo. On a server, the camera only works over HTTPS or on `localhost`; uploading works anywhere.

## Usage

```html
<link rel="stylesheet" href="css/quickpic.css">
<script src="js/quickpic.js"></script>
```

```js
document.addEventListener('quickpicresults', function (e) {
    console.log(e.detail.name, e.detail.base64);
});

// Call this from a click handler. The dialog opens immediately.
new QuickPic({
    file: new QuickPicFile({
        supported_extensions: ['jpg', 'jpeg', 'png', 'pdf'],
        size_limit: 10 * 1024 * 1024
    })
});
```

### QuickPic options

| Option | Default | Description |
| --- | --- | --- |
| `file` | no limits | A `QuickPicFile`, or a plain object with the same options |
| `max_dimension` | `1920` | Longest side of a captured photo, in pixels |
| `quality` | `0.9` | JPEG quality of a captured photo, 0 to 1. Lowered if needed to meet `size_limit` |

Uploaded files are never resized or recompressed.

### QuickPicFile options

| Option | Description |
| --- | --- |
| `supported_extensions` | Allowed extensions, such as `['jpg', 'pdf']` |
| `supported_types` | Allowed types, such as `['image']` or `['image/png']` |
| `size_limit` | Maximum size in bytes |

Any other properties are passed through to the result.

### Result

`event.detail` includes:

| Property | Description |
| --- | --- |
| `base64` | The contents as a data URL |
| `blob` | The contents as a `Blob`; better for uploads and object URLs |
| `name`, `size`, `lastModified` | File details |
| `type`, `extension` | For example `image` and `jpeg` |

## Upgrading

The `File` class is now `QuickPicFile`, because the old name replaced the browser's built-in `File`. Change `new File({...})` to `new QuickPicFile({...})`, and add the stylesheet.
