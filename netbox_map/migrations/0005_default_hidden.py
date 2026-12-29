# What a map hides when it opens: one JSON column on the map's own table.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('netbox_map', '0004_hidden_suggestions'),
    ]

    operations = [
        migrations.AddField(
            model_name='map',
            name='default_hidden',
            field=models.JSONField(blank=True, default=list, verbose_name='hidden when opened'),
        ),
    ]
