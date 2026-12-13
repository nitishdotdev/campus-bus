# Live trip comparison

Chromium at 1280 × 860, using synthetic colleges and browser GPS against local PostgreSQL. Each capture shows the same stage of a fresh trip. Identifiers and times differ between runs. Baseline UI and server source from `1357d0a`. The shared geofence build was common to both captures, which occurred before stop progression. No external tiles or real passenger information.

| Dashboard | Before | After |
| --- | --- | --- |
| Admin map popup | ![Original popup](before-admin.jpg) | ![Driver and confidence](after-admin.jpg) |
| Student tracked bus | ![Original timeline](before-student.jpg) | ![Upcoming estimates](after-student.jpg) |
| Driver GPS | ![Original GPS panel](before-driver.jpg) | ![Server acknowledgement](after-driver.jpg) |
| Super Admin bus details | ![Original details](before-platform.jpg) | ![ETA and wrapped route code](after-platform.jpg) |
