create table site_viewers (
  site text not null,
  access_epoch text not null,
  subject text not null,
  primary key (site, access_epoch, subject)
);
