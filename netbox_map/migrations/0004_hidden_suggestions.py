# Cable suggestions hidden on a map: one JSON column on the map's own table.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('netbox_map', '0003_wireless_link_routes'),
    ]

    operations = [
        migrations.AddField(
            model_name='map',
            name='hidden_suggestions',
            field=models.JSONField(blank=True, default=dict, verbose_name='hidden suggestions'),
        ),
    ]
